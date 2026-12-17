import { NextRequest, NextResponse } from 'next/server'
import { createClient as createServiceSupabaseClient, type SupabaseClient } from '@supabase/supabase-js'
import { createClient } from '@/lib/supabase/server'
import { isInternalStaffEmail } from '@/lib/tenant-access'
import { z } from 'zod'
import { KintoneApiClient } from '@/lib/kintone/api-client'
import { decryptJson } from '@/lib/crypto/secretStore'

/**
 * connectors / credentials are no longer readable with the anon key, so this route
 * checks the signed-in user first and then reads with the service role.
 * Only Funtoco staff (@funtoco.jp) may use the connector mapping admin.
 */
async function getAuthorizedClient(): Promise<
  { supabase: SupabaseClient; response?: never } | { supabase?: never; response: NextResponse }
> {
  const userClient = await createClient()
  const { data: { user } } = await userClient.auth.getUser()

  if (!user) {
    return { response: NextResponse.json({ error: 'Unauthorized' }, { status: 401 }) }
  }
  if (!isInternalStaffEmail(user.email)) {
    return { response: NextResponse.json({ error: 'Forbidden' }, { status: 403 }) }
  }

  const url = process.env.NEXT_PUBLIC_SUPABASE_URL
  const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY
  if (!url || !serviceKey) {
    return { response: NextResponse.json({ error: 'Missing Supabase configuration' }, { status: 500 }) }
  }

  return {
    supabase: createServiceSupabaseClient(url, serviceKey, {
      auth: { autoRefreshToken: false, persistSession: false },
    }),
  }
}

const updateFieldsSchema = z.object({
  fields: z.array(z.object({
    source_field_code: z.string(),
    target_field_id: z.string(),
    is_update_key: z.boolean().optional().default(false)
  }))
})

export async function GET(
  request: NextRequest,
  { params }: { params: { id: string; mappingId: string } }
) {
  try {
    const { id: connectorId, mappingId } = params
    const auth = await getAuthorizedClient()
    if (auth.response) {
      return auth.response
    }
    const supabase = auth.supabase
    
    // Verify connector exists
    const { data: connector, error: connectorError } = await supabase
      .from('connectors')
      .select('id, tenant_id')
      .eq('id', connectorId)
      .single()
    
    if (connectorError || !connector) {
      return NextResponse.json(
        { error: 'Connector not found' },
        { status: 404 }
      )
    }
    
    // Verify mapping exists and belongs to this connector
    const { data: mapping, error: mappingError } = await supabase
      .from('connector_app_mappings')
      .select('id, connector_id')
      .eq('id', mappingId)
      .eq('connector_id', connectorId)
      .single()
    
    if (mappingError || !mapping) {
      return NextResponse.json(
        { error: 'Mapping not found' },
        { status: 404 }
      )
    }
    
    // Get field mappings for this mapping
    const { data: fieldMappings, error: fieldMappingsError } = await supabase
      .from('connector_field_mappings')
      .select('*')
      .eq('app_mapping_id', mappingId)
      .order('created_at', { ascending: true })
    
    if (fieldMappingsError) {
      console.error('Error fetching field mappings:', fieldMappingsError)
      return NextResponse.json(
        { error: 'Failed to fetch field mappings' },
        { status: 500 }
      )
    }
    
    return NextResponse.json({
      fields: fieldMappings || [],
      mappingId,
      fieldCount: fieldMappings?.length || 0
    })
    
  } catch (error) {
    console.error('Error fetching field mappings:', error)
    return NextResponse.json(
      { error: 'Internal server error' },
      { status: 500 }
    )
  }
}

export async function POST(
  request: NextRequest,
  { params }: { params: { id: string; mappingId: string } }
) {
  try {
    const { id: connectorId, mappingId } = params
    const body = await request.json()
    
    // Validate request body
    const validatedData = updateFieldsSchema.parse(body)
    
    const auth = await getAuthorizedClient()
    if (auth.response) {
      return auth.response
    }
    const supabase = auth.supabase
    
    // Verify connector exists
    const { data: connector, error: connectorError } = await supabase
      .from('connectors')
      .select('id, tenant_id')
      .eq('id', connectorId)
      .single()
    
    if (connectorError || !connector) {
      return NextResponse.json(
        { error: 'Connector not found' },
        { status: 404 }
      )
    }
    
    // Verify mapping exists and belongs to this connector
    const { data: mapping, error: mappingError } = await supabase
      .from('connector_app_mappings')
      .select('id, connector_id')
      .eq('id', mappingId)
      .eq('connector_id', connectorId)
      .single()
    
    if (mappingError || !mapping) {
      return NextResponse.json(
        { error: 'Mapping not found' },
        { status: 404 }
      )
    }
    
    // Get app mapping to find source app ID
    const { data: appMapping, error: appMappingError } = await supabase
      .from('connector_app_mappings')
      .select('source_app_id')
      .eq('id', mappingId)
      .single()
    
    if (appMappingError || !appMapping) {
      return NextResponse.json(
        { error: 'App mapping not found' },
        { status: 404 }
      )
    }

    // Get Kintone field information to populate source_field_type and source_field_name
    let kintoneFields: any[] = []
    try {
      // Get Kintone config and token
      const { data: configCreds } = await supabase
        .from('credentials')
        .select('*')
        .eq('connector_id', connectorId)
        .eq('type', 'kintone_config')
        .order('created_at', { ascending: false })
        .limit(1)
        .single()

      const { data: tokenCreds } = await supabase
        .from('credentials')
        .select('*')
        .eq('connector_id', connectorId)
        .eq('type', 'kintone_token')
        .order('created_at', { ascending: false })
        .limit(1)
        .single()

      if (configCreds && tokenCreds) {
        let kintoneConfig
        if (configCreds.payload) {
          kintoneConfig = JSON.parse(configCreds.payload)
        } else if (configCreds.payload_encrypted) {
          kintoneConfig = decryptJson(configCreds.payload_encrypted)
        }

        let tokenData
        if (tokenCreds.payload) {
          tokenData = JSON.parse(tokenCreds.payload)
        } else if (tokenCreds.payload_encrypted) {
          tokenData = decryptJson(tokenCreds.payload_encrypted)
        }

        if (kintoneConfig?.domain && tokenData?.access_token) {
          const kintoneClient = new KintoneApiClient({ 
            domain: kintoneConfig.domain, 
            accessToken: tokenData.access_token 
          })
          kintoneFields = await kintoneClient.getAppFields(String(appMapping.source_app_id))
        }
      }
    } catch (error) {
      console.warn('Failed to fetch Kintone fields for field mapping:', error)
      // Continue without field type information
    }

    // Delete existing field mappings for this mapping
    const { error: deleteError } = await supabase
      .from('connector_field_mappings')
      .delete()
      .eq('app_mapping_id', mappingId)
    
    if (deleteError) {
      console.error('Error deleting existing field mappings:', deleteError)
      return NextResponse.json(
        { error: 'Failed to delete existing field mappings' },
        { status: 500 }
      )
    }
    
    // Insert new field mappings with Kintone field information
    const fieldMappings = validatedData.fields.map(field => {
      // Find corresponding Kintone field information
      const kintoneField = kintoneFields.find(f => f.code === field.source_field_code)
      
      return {
        connector_id: connectorId,
        app_mapping_id: mappingId,
        source_field_id: field.source_field_code,
        source_field_code: field.source_field_code,
        source_field_name: kintoneField?.label || field.source_field_code,
        source_field_type: kintoneField?.type || 'UNKNOWN',
        target_field_id: field.target_field_id,
        is_required: false,
        is_active: true,
        is_update_key: field.is_update_key || false,
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString()
      }
    })
    
    const { error: insertError } = await supabase
      .from('connector_field_mappings')
      .insert(fieldMappings)
    
    if (insertError) {
      console.error('Error inserting field mappings:', insertError)
      return NextResponse.json(
        { error: 'Failed to insert field mappings' },
        { status: 500 }
      )
    }
    
    // Update mapping timestamp
    const { error: updateError } = await supabase
      .from('connector_app_mappings')
      .update({ updated_at: new Date().toISOString() })
      .eq('id', mappingId)
    
    if (updateError) {
      console.error('Error updating mapping timestamp:', updateError)
      // Don't fail the request for this
    }
    
    return NextResponse.json({
      success: true,
      message: 'Field mappings updated successfully',
      mappingId,
      fieldCount: fieldMappings.length
    })
    
  } catch (error) {
    console.error('Error updating field mappings:', error)
    
    if (error instanceof z.ZodError) {
      return NextResponse.json(
        { error: 'Invalid request data', details: error.errors },
        { status: 400 }
      )
    }
    
    return NextResponse.json(
      { error: 'Internal server error' },
      { status: 500 }
    )
  }
}