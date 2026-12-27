// Match the eligibility predicates used by claimDue*JobsForReconcile,
// including expired leases and BRL post-delivery side effects. No customer data is returned.
function parseNextDue(rows) {
  const value=rows?.[0]?.next_due_ms;
  if(value==null) return null;
  const number=Number(value);
  if(!Number.isFinite(number)) throw new Error('Invalid next due timestamp');
  return number;
}
export async function nextUsdDeliveryDue(sql) {
  return parseNextDue(await sql`
    SELECT EXTRACT(EPOCH FROM MIN(
      CASE
        WHEN overall_status = 'processing' THEN COALESCE(lease_expires_at,NOW())
        WHEN overall_status IN ('pending_retry','invited_pending','partial_error','failed')
          THEN GREATEST(COALESCE(next_retry_at,NOW()),COALESCE(lease_expires_at,NOW()))
      END
    ))*1000 AS next_due_ms
    FROM usd_delivery_jobs
    WHERE overall_status IN ('processing','pending_retry','invited_pending','partial_error','failed')
  `);
}
export async function nextBrlDeliveryDue(sql) {
  return parseNextDue(await sql`
    SELECT EXTRACT(EPOCH FROM MIN(
      CASE
        WHEN overall_status = 'processing' THEN COALESCE(lease_expires_at,NOW())
        WHEN overall_status IN ('pending_retry','invited_pending','partial_error','failed')
          THEN GREATEST(COALESCE(next_retry_at,NOW()),COALESCE(lease_expires_at,NOW()))
        WHEN overall_status = 'enrolled_v3' AND side_effects_attempts < max_attempts
          AND side_effects_next_retry_at IS NOT NULL AND
          ((ga4_sent = FALSE AND ga4_skipped = FALSE) OR (legacy_license_sent = FALSE AND legacy_license_skipped = FALSE))
          THEN GREATEST(side_effects_next_retry_at,COALESCE(lease_expires_at,NOW()))
      END
    ))*1000 AS next_due_ms
    FROM brl_delivery_jobs
    WHERE overall_status IN ('processing','pending_retry','invited_pending','partial_error','failed','enrolled_v3')
  `);
}

