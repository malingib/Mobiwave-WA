#!/usr/bin/env bash
set -euo pipefail

migration="supabase/migrations/20261203120000_fix_tenant_usage_series_day_clamp.sql"
expected="days integer := least(greatest(coalesce(p_days, 30), 1), 365);"

if ! grep -Fq "$expected" "$migration"; then
  echo "tenant_usage_series migration is missing the bounded day clamp"
  exit 1
fi

psql "$DATABASE_URL" -v ON_ERROR_STOP=1 <<'SQL'
do $$
declare
  input_days integer;
  actual_days integer;
  expected_days integer;
begin
  foreach input_days in array array[null, -10, 0, 1, 30, 365, 366, 900] loop
    expected_days := case
      when input_days is null then 30
      when input_days < 1 then 1
      when input_days > 365 then 365
      else input_days
    end;
    actual_days := least(greatest(coalesce(input_days, 30), 1), 365);
    if actual_days <> expected_days then
      raise exception 'Unexpected day clamp for input %: got %, expected %',
        input_days, actual_days, expected_days;
    end if;
  end loop;
end;
$$;
SQL

echo "tenant_usage_series day clamp regression test passed"
