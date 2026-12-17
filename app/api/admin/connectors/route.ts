/**
 * Admin API for connector management
 * POST /api/admin/connectors - Create new connector with BYOC credentials
 */

import { NextRequest, NextResponse } from 'next/server'
import { requireInternalStaff } from '@/lib/security/require-staff'
import { z } from 'zod'
import { listConnectors, createConnector, getCredential, getConnectionStatus, listAllConnectors } from '@/lib/db/connectors'
import { createAdminClient } from '@/lib/supabase/client'
import { computeRedirectUri } from '@/lib/utils/redirect-uri'

// Use Node.js runtime for crypto operations
export const runtime = 'nodejs'

// Helper function to get tenant info
// サーバー側なので、会社名はサービスロールで読む（公開キーでは tenants を読めず
// 「Unknown Tenant」になっていた）
async function getTenantInfo(tenantId: string | null | undefined) {
  if (!tenantId) return null
  try {
    const { data, error } = await createAdminClient()
      .from('tenants')
      .select('id, name, slug')
      .eq('id', tenantId)
      .maybeSingle()
    if (error) throw error
    return data
  } catch (error) {
    console.error(`Failed to get tenant info for ${tenantId}:`, error)
    return null
  }
}

// Validation schema for new connector system
const createConnectorSchema = z.object({
  name: z.string().min(1, 'Name is required'),
  tenantId: z.string().uuid().optional().or(z.literal('').optional()),
  provider: z.enum(['kintone', 'hubspot']),
  providerConfig: z.record(z.any()).default({}),
  clientId: z.string().min(1, 'Client ID is required'),
  clientSecret: z.string().min(1, 'Client Secret is required'),
  scopes: z.array(z.string()).min(1, 'At least one scope is required')
})

export async function GET(request: NextRequest) {
  const staffAuth = await requireInternalStaff(request)
  if (staffAuth instanceof NextResponse) return staffAuth

  try {
    const { searchParams } = new URL(request.url)
    const tenantId = searchParams.get('tenantId')
    const searchQuery = searchParams.get('q')
    
    // Get all connectors if no specific tenantId is provided
    let connectors
    if (tenantId) {
      connectors = await listConnectors(tenantId)
    } else {
      // Get all connectors from all tenants
      connectors = await listAllConnectors()
    }
    
    // Enrich connectors with config, status data, and tenant info
    const enrichedConnectors = await Promise.all(
      connectors.map(async (connector) => {
        try {
          // Get connection status
          const status = await getConnectionStatus(connector.id)
          
          // Get tenant info
          const tenantInfo = await getTenantInfo(connector.tenant_id)
          
          // For now, use mock config to avoid encryption issues
          const mockConfig = {
            subdomain: 'funtoco'
          }
          
          return {
            id: connector.id,
            name: connector.display_name,
            provider: connector.provider,
            status: status?.status || 'disconnected',
            provider_config: mockConfig,
            tenant_id: connector.tenant_id,
            tenant_name: tenantInfo?.name || 'Unknown Tenant',
            created_at: connector.created_at,
            updated_at: connector.updated_at
          }
        } catch (error) {
          console.error(`Failed to enrich connector ${connector.id}:`, error)
          return {
            id: connector.id,
            name: connector.display_name,
            provider: connector.provider,
            status: 'error',
            provider_config: { subdomain: 'funtoco' },
            tenant_id: connector.tenant_id,
            tenant_name: 'Unknown Tenant',
            created_at: connector.created_at,
            updated_at: connector.updated_at
          }
        }
      })
    )
    
    // Filter by search query if provided
    let filteredConnectors = enrichedConnectors
    if (searchQuery) {
      filteredConnectors = enrichedConnectors.filter(connector =>
        connector.name.toLowerCase().includes(searchQuery.toLowerCase()) ||
        connector.provider.toLowerCase().includes(searchQuery.toLowerCase())
      )
    }
    
    return NextResponse.json({
      connectors: filteredConnectors,
      total: filteredConnectors.length
    })
    
  } catch (error) {
    console.error('Get connectors error:', error)
    return NextResponse.json(
      { error: 'Failed to fetch connectors' },
      { status: 500 }
    )
  }
}

export async function POST(request: NextRequest) {
  const staffAuth = await requireInternalStaff(request)
  if (staffAuth instanceof NextResponse) return staffAuth

  try {
    const body = await request.json()
    
    // Validate input
    const validatedData = createConnectorSchema.parse(body)
    const { name, tenantId, provider, providerConfig, clientId, clientSecret, scopes } = validatedData
    
    // Create connector using new system
    const connectorId = await createConnector({
      tenant_id: tenantId && tenantId.length > 0 ? tenantId : null,
      provider,
      display_name: name
    })
    
    // Store Kintone configuration
    if (provider === 'kintone') {
      // For now, store as plain text to avoid encryption issues
      const { createClient } = require('@supabase/supabase-js')
      const supabase = createClient(
        process.env.NEXT_PUBLIC_SUPABASE_URL,
        process.env.SUPABASE_SERVICE_ROLE_KEY
      )
      
      const configData = {
        domain: `https://${providerConfig.subdomain}.cybozu.com`,
        clientId: clientId,
        clientSecret: clientSecret,
        scope: ['k:app_record:read', 'k:app_settings:read'] // Valid Kintone scopes
      }
      
      // Store as plain text JSON
      const { error: credError } = await supabase
        .from('credentials')
        .insert({
          connector_id: connectorId,
          type: 'kintone_config',
          payload: JSON.stringify(configData),
          format: 'plain'
        })
      
      if (credError) {
        throw new Error(`Failed to store credential: ${credError.message}`)
      }
    }
    
    return NextResponse.json({
      success: true,
      connectorId,
      message: 'Connector created successfully'
    })
    
  } catch (error) {
    console.error('Create connector error:', error)
    
    if (error instanceof z.ZodError) {
      return NextResponse.json(
        { 
          error: 'Validation failed',
          details: error.errors
        },
        { status: 400 }
      )
    }
    
    return NextResponse.json(
      { error: 'Internal server error' },
      { status: 500 }
    )
  }
}
