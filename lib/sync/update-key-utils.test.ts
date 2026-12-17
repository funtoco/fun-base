import assert from 'node:assert/strict'
import { describe, test } from 'vitest'
import type { SupabaseClient } from '@supabase/supabase-js'

import {
  DEFAULT_ID_UPDATE_KEY,
  UpdateKeyLookupError,
  getUpdateKeys,
  getUpdateKeysByConnector,
} from './update-key-utils'

type QueryResult = { data: unknown; error: unknown }

/**
 * Minimal stand-in for the Supabase query builder: every chained call returns
 * the builder, and awaiting it resolves to the result registered for the table.
 */
function fakeSupabase(results: Record<string, QueryResult>) {
  const calls: string[] = []
  const client = {
    from(table: string) {
      calls.push(table)
      const result = results[table] ?? { data: [], error: null }
      const builder: any = {
        select: () => builder,
        eq: () => builder,
        order: () => builder,
        then: (resolve: (value: QueryResult) => unknown, reject?: (reason: unknown) => unknown) =>
          Promise.resolve(result).then(resolve, reject),
      }
      return builder
    },
  }
  return { client: client as unknown as SupabaseClient, calls }
}

const HRID_KEY = {
  source_field_code: 'HRID',
  target_field_id: 'external_id',
  is_required: true,
  sort_order: 0,
  is_update_key: true,
}

describe('getUpdateKeys', () => {
  test('returns the configured update keys', async () => {
    const { client } = fakeSupabase({
      connector_field_mappings: { data: [HRID_KEY], error: null },
    })
    assert.deepEqual(await getUpdateKeys(client, 'mapping-1'), [HRID_KEY])
  })

  test('falls back to $id -> id only when no update key is configured', async () => {
    const { client } = fakeSupabase({
      connector_field_mappings: { data: [], error: null },
    })
    assert.deepEqual(await getUpdateKeys(client, 'mapping-1'), [DEFAULT_ID_UPDATE_KEY])
  })

  test('throws instead of falling back to $id when the lookup fails', async () => {
    const { client } = fakeSupabase({
      connector_field_mappings: {
        data: null,
        error: { message: 'TypeError: fetch failed' },
      },
    })
    await assert.rejects(getUpdateKeys(client, 'mapping-1'), UpdateKeyLookupError)
  })
})

describe('getUpdateKeysByConnector', () => {
  test('uses the given app mapping id directly', async () => {
    const { client, calls } = fakeSupabase({
      connector_field_mappings: { data: [HRID_KEY], error: null },
    })
    assert.deepEqual(
      await getUpdateKeysByConnector(client, 'connector-1', 'people', 'mapping-1'),
      [HRID_KEY]
    )
    assert.deepEqual(calls, ['connector_field_mappings'])
  })

  test('throws when the app mapping lookup fails', async () => {
    const { client } = fakeSupabase({
      connector_app_mappings: { data: null, error: { message: 'fetch failed' } },
    })
    await assert.rejects(
      getUpdateKeysByConnector(client, 'connector-1', 'people'),
      UpdateKeyLookupError
    )
  })

  test('falls back to $id -> id when the connector has no active app mapping', async () => {
    const { client } = fakeSupabase({
      connector_app_mappings: { data: [], error: null },
    })
    assert.deepEqual(
      await getUpdateKeysByConnector(client, 'connector-1', 'people'),
      [DEFAULT_ID_UPDATE_KEY]
    )
  })
})
