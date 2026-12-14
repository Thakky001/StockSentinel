-- ============================================================================
-- Migration 002: V2.1 Schema Completion
--
-- Brings pre-existing databases in line with db/init.sql:
--   1. Adds the V2/V2.1 risk-management & scoring columns to screener_signals.
--   2. Widens the entry_status CHECK constraint from 4 to 6 lifecycle states.
--   3. Creates the missing active_breakout_signals lifecycle table.
--
-- Safe to re-run: every statement is idempotent.
-- ============================================================================

-- ----------------------------------------------------------------------------
-- 1. screener_signals — V2 / V2.1 columns
-- ----------------------------------------------------------------------------
ALTER TABLE screener_signals ADD COLUMN IF NOT EXISTS sma_10w NUMERIC(12, 4);
ALTER TABLE screener_signals ADD COLUMN IF NOT EXISTS base_tightness_pct NUMERIC(8, 4);
ALTER TABLE screener_signals ADD COLUMN IF NOT EXISTS atr_14w NUMERIC(12, 4);
ALTER TABLE screener_signals ADD COLUMN IF NOT EXISTS market_regime VARCHAR(32);
ALTER TABLE screener_signals ADD COLUMN IF NOT EXISTS recommended_shares INT;
ALTER TABLE screener_signals ADD COLUMN IF NOT EXISTS risk_per_share NUMERIC(12, 4);
ALTER TABLE screener_signals ADD COLUMN IF NOT EXISTS active_stop_loss NUMERIC(12, 4);
ALTER TABLE screener_signals ADD COLUMN IF NOT EXISTS highest_price_since_entry NUMERIC(12, 4);
ALTER TABLE screener_signals ADD COLUMN IF NOT EXISTS peak_gain_pct NUMERIC(8, 2);
ALTER TABLE screener_signals ADD COLUMN IF NOT EXISTS earnings_warning VARCHAR(64);
ALTER TABLE screener_signals ADD COLUMN IF NOT EXISTS quality_score NUMERIC(5, 1);
ALTER TABLE screener_signals ADD COLUMN IF NOT EXISTS quality_grade VARCHAR(10);
ALTER TABLE screener_signals ADD COLUMN IF NOT EXISTS initial_breakout_score NUMERIC(5, 1);
ALTER TABLE screener_signals ADD COLUMN IF NOT EXISTS current_action_score NUMERIC(5, 1);
ALTER TABLE screener_signals ADD COLUMN IF NOT EXISTS score_badge VARCHAR(32);
ALTER TABLE screener_signals ADD COLUMN IF NOT EXISTS score_breakdown JSONB;

-- ----------------------------------------------------------------------------
-- 2. screener_signals — 6-tier entry_status constraint
-- ----------------------------------------------------------------------------
ALTER TABLE screener_signals DROP CONSTRAINT IF EXISTS chk_screener_signals_entry_status;
ALTER TABLE screener_signals
    ADD CONSTRAINT chk_screener_signals_entry_status CHECK (
        entry_status IN (
            'IN_BUY_ZONE', 'EXTENDED', 'PROFIT_RUN',
            'TRAILING_WARNING', 'BELOW_ENTRY', 'STOPPED_OUT'
        )
    );

-- ----------------------------------------------------------------------------
-- 3. active_breakout_signals — lifecycle tracker table
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS active_breakout_signals (
    symbol VARCHAR(16) PRIMARY KEY,
    breakout_date DATE NOT NULL,
    entry_price NUMERIC(12, 4) NOT NULL,
    max_buy_price NUMERIC(12, 4) NOT NULL,
    initial_stop_loss NUMERIC(12, 4) NOT NULL,
    active_stop_loss NUMERIC(12, 4) NOT NULL,
    highest_price_since_entry NUMERIC(12, 4) NOT NULL,
    current_price NUMERIC(12, 4) NOT NULL,
    peak_gain_pct NUMERIC(8, 2) NOT NULL,
    current_gain_pct NUMERIC(8, 2) NOT NULL,
    status VARCHAR(32) NOT NULL,
    recommended_shares INT NOT NULL,
    earnings_warning VARCHAR(64),
    quality_score NUMERIC(5, 1),
    quality_grade VARCHAR(10),
    initial_breakout_score NUMERIC(5, 1),
    current_action_score NUMERIC(5, 1),
    score_badge VARCHAR(32),
    score_breakdown JSONB,
    updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- Legacy environments may already have the table from a manual setup:
-- make sure every column exists before adding constraints/indexes.
ALTER TABLE active_breakout_signals ADD COLUMN IF NOT EXISTS quality_score NUMERIC(5, 1);
ALTER TABLE active_breakout_signals ADD COLUMN IF NOT EXISTS quality_grade VARCHAR(10);
ALTER TABLE active_breakout_signals ADD COLUMN IF NOT EXISTS initial_breakout_score NUMERIC(5, 1);
ALTER TABLE active_breakout_signals ADD COLUMN IF NOT EXISTS current_action_score NUMERIC(5, 1);
ALTER TABLE active_breakout_signals ADD COLUMN IF NOT EXISTS score_badge VARCHAR(32);
ALTER TABLE active_breakout_signals ADD COLUMN IF NOT EXISTS score_breakdown JSONB;

DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint WHERE conname = 'chk_active_breakout_status'
    ) THEN
        ALTER TABLE active_breakout_signals
            ADD CONSTRAINT chk_active_breakout_status CHECK (
                status IN (
                    'IN_BUY_ZONE', 'EXTENDED', 'PROFIT_RUN',
                    'TRAILING_WARNING', 'BELOW_ENTRY', 'STOPPED_OUT'
                )
            );
    END IF;
END
$$;

CREATE INDEX IF NOT EXISTS idx_screener_signals_date_quality
    ON screener_signals (scan_date DESC, quality_score DESC NULLS LAST);

CREATE INDEX IF NOT EXISTS idx_active_breakout_status
    ON active_breakout_signals (status);

CREATE INDEX IF NOT EXISTS idx_active_breakout_breakout_date
    ON active_breakout_signals (breakout_date DESC);

CREATE INDEX IF NOT EXISTS idx_active_breakout_updated_at
    ON active_breakout_signals (updated_at DESC);
