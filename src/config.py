import os

# --- Directory Paths ---
BASE_DIR = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DATA_STORE_DIR = os.path.join(BASE_DIR, "data_store")
PUBLIC_DIR = os.path.join(BASE_DIR, "public")
PUBLIC_DATA_DIR = os.path.join(PUBLIC_DIR, "data")
ASSETS_DIR = os.path.join(PUBLIC_DIR, "assets")

# --- Internal Cumulative Storage Files (data_store/) ---
LATEST_PROFITABILITY_FILE = os.path.join(DATA_STORE_DIR, "latest_profitability.json")
HISTORY_PROFITABILITY_FILE = os.path.join(DATA_STORE_DIR, "history_profitability.json")

LATEST_ORDERBOOK_FILE = os.path.join(DATA_STORE_DIR, "latest_orderbook.json")
HISTORY_ORDERBOOK_FILE = os.path.join(DATA_STORE_DIR, "history_orderbook.json")
HISTORY_SIGNALS_FILE = os.path.join(DATA_STORE_DIR, "signal_history.json.gz")
HISTORY_FORECAST_LOG_FILE = os.path.join(DATA_STORE_DIR, "forecast_log.json.gz")

LATEST_TRADES_FILE = os.path.join(DATA_STORE_DIR, "latest_trades.json.gz")
LEGACY_LATEST_TRADES_FILE = os.path.join(DATA_STORE_DIR, "latest_trades.json")
HISTORY_TRADES_FILE = os.path.join(DATA_STORE_DIR, "history_trades.json")
DAILY_TRADER_STATS_DIR = os.path.join(DATA_STORE_DIR, "daily_trader_stats")
LEGACY_DAILY_TRADER_STATS_FILE = os.path.join(DATA_STORE_DIR, "daily_trader_stats.json")
DAILY_STATS_RETENTION_DAYS = 31

MARKET_LEADERBOARDS_FILE = os.path.join(DATA_STORE_DIR, "market_leaderboards.json")
LATEST_COMPANIES_FILE = os.path.join(DATA_STORE_DIR, "latest_companies.json")
COMPANY_OWNER_CACHE_FILE = os.path.join(DATA_STORE_DIR, "company_owner_cache.json.gz")
HISTORY_COMPANIES_FILE = os.path.join(DATA_STORE_DIR, "history_companies.json")
KNOWN_PLAYERS_FILE = os.path.join(DATA_STORE_DIR, "known_players.json")
PLAYER_META_CACHE_FILE = os.path.join(DATA_STORE_DIR, "player_meta_cache.json")

# --- Frontend Static JSON Slices (public/data/) ---
FE_META_FILE = os.path.join(PUBLIC_DATA_DIR, "meta.json")
FE_PROFITABILITY_FILE = os.path.join(PUBLIC_DATA_DIR, "profitability.json")
FE_PROFITABILITY_HISTORY_FILE = os.path.join(PUBLIC_DATA_DIR, "profitability_history.json")
FE_ORDERBOOK_FILE = os.path.join(PUBLIC_DATA_DIR, "orderbook.json")
FE_ORDERBOOK_HISTORY_FILE = os.path.join(PUBLIC_DATA_DIR, "orderbook_history.json")
FE_TRADES_FILE = os.path.join(PUBLIC_DATA_DIR, "trades.json")
FE_TRADES_HISTORY_FILE = os.path.join(PUBLIC_DATA_DIR, "trades_history.json")
FE_LEADERBOARDS_FILE = os.path.join(PUBLIC_DATA_DIR, "leaderboards.json")
FE_LEADERBOARD_DAYS_FILE = os.path.join(PUBLIC_DATA_DIR, "leaderboard_days.json")
FE_COMPANIES_FILE = os.path.join(PUBLIC_DATA_DIR, "companies.json")
FE_COMPANIES_HISTORY_FILE = os.path.join(PUBLIC_DATA_DIR, "companies_history.json")
FE_ANALYTICS_FILE = os.path.join(PUBLIC_DATA_DIR, "analytics.json")
FE_ANALYTICS_HISTORY_FILE = os.path.join(PUBLIC_DATA_DIR, "analytics_history.json")

# --- Company Analyzer Configuration ---
COMPANY_OWNER_CACHE_TTL_SECONDS = 24 * 60 * 60
COMPANY_OWNER_ACTIVITY_WINDOW_SECONDS = 60 * 60
COMPANY_MIN_USER_XP = 6300  # Level 15+ threshold (14 * 15 * 30 = 6300 XP)

# --- API Configuration ---
API_KEYS = [
    key
    for key in [
        os.environ.get("WEALTHRATE1"),
        os.environ.get("WEALTHRATE2"),
        os.environ.get("WEALTHRATE3"),
    ]
    if key
]

# --- History Retention, Multi-Resolution Downsampling & Spike Cleaner ---
HISTORY_RETENTION_DAYS = 180            # 6 months rolling retention across all histories
DATA_STORE_RAW_DAYS = 35                # Keep >=35 raw days in data_store for 30d analytics calibration
DATA_STORE_ARCHIVE_BUCKET_SEC = 6 * 3600  # Compact 35-180d data_store tail to 6h clock-aligned buckets

# Frontend chart export tiers (public/data/*_history.json)
FE_HISTORY_RAW_DAYS = 7                 # 0-7d: 100% raw (24H, 3D, 7D buttons)
FE_HISTORY_MID_DAYS = 30                # 7-30d: 2h averaged buckets (30D button)
FE_HISTORY_MID_BUCKET_SEC = 2 * 3600
FE_HISTORY_ARCHIVE_BUCKET_SEC = 6 * 3600  # 30-180d: 6h averaged buckets (All Time)

# Frontend Forecast History tiers (public/data/analytics_history.json)
FE_ANALYTICS_RAW_DAYS = 31              # 0-31d raw (30D view + 24h lookback buffer for Compare mode)
FE_ANALYTICS_ARCHIVE_BUCKET_SEC = 3 * 3600  # 31-180d: nearest real snapshot every 3h (no averaging)

MAX_HISTORY_POINTS = 12288              # Legacy constant kept for backwards compatibility
SPARKLINE_POINTS = 42  # ~7 days of 4-hour intervals or last 42 snapshots
THRESHOLD_MULTIPLIER = 1.3
GLOBAL_COEF_MIN = 0.45
GLOBAL_COEF_THRESH = 1.35

# --- Item Definitions (Manufactured & Raw Resources with PP > 0) ---
ITEM_PRETTY_NAMES = {
    "lead": "Lead",
    "cookedFish": "Cooked Fish",
    "iron": "Iron",
    "lightAmmo": "Light Ammo",
    "limestone": "Limestone",
    "steel": "Steel",
    "livestock": "Livestock",
    "concrete": "Concrete",
    "fish": "Fish",
    "steak": "Steak",
    "petroleum": "Petroleum",
    "ammo": "Ammo",
    "oil": "Oil",
    "coca": "Mysterious Plant",
    "cocain": "Pill",
    "bread": "Bread",
    "heavyAmmo": "Heavy Ammo",
    "grain": "Grain",
    "wood": "Wood",
    "paper": "Paper",
}

ITEM_PRODUCTION_POINTS = {
    "lead": 1,
    "cookedFish": 40,
    "iron": 1,
    "lightAmmo": 1,
    "limestone": 1,
    "steel": 10,
    "livestock": 20,
    "concrete": 10,
    "fish": 40,
    "steak": 20,
    "petroleum": 1,
    "ammo": 4,
    "oil": 1,
    "coca": 1,
    "cocain": 200,
    "bread": 10,
    "heavyAmmo": 16,
    "grain": 1,
    "wood": 1,
    "paper": 1,
}

# --- Unmanufactured Market Items (0 PP) ---
MARKET_EXTRA_ITEMS = {
    "scraps": "Scraps",
    "case1": "Case",
    "case2": "Elite Case",
}

ALL_MARKET_ITEMS = {
    **ITEM_PRETTY_NAMES,
    **MARKET_EXTRA_ITEMS,
}

ALL_ITEMS_PP = {
    **ITEM_PRODUCTION_POINTS,
    "scraps": 0,
    "case1": 0,
    "case2": 0,
}

ITEM_SHORT_NAMES = {
    "coca": "Plant",
    "heavyAmmo": "H. Ammo",
    "lightAmmo": "L. Ammo",
    "cookedFish": "C. Fish",
    "limestone": "Limest.",
    "petroleum": "Petrol.",
    "concrete": "Concr.",
    "livestock": "L.stock",
    "case2": "Elite C.",
}

# Fallback production recipes (also dynamically fetched from gameConfig)
DEFAULT_RECIPES = {
    "lead": {},
    "iron": {},
    "limestone": {},
    "wood": {},
    "grain": {},
    "livestock": {},
    "fish": {},
    "coca": {},
    "petroleum": {},
    "cookedFish": {"fish": 1},
    "steak": {"livestock": 1},
    "bread": {"grain": 10},
    "cocain": {"coca": 200},
    "oil": {"petroleum": 1},
    "steel": {"iron": 10},
    "concrete": {"limestone": 10},
    "paper": {"wood": 1},
    "lightAmmo": {"lead": 1},
    "ammo": {"lead": 4},
    "heavyAmmo": {"lead": 16},
}

ITEM_COLORS = {
    "fish": "#3b82f6",
    "cookedFish": "#60a5fa",
    "livestock": "#ef4444",
    "steak": "#f87171",
    "grain": "#eab308",
    "bread": "#facc15",
    "coca": "#10b981",
    "cocain": "#34d399",
    "petroleum": "#8b5cf6",
    "oil": "#a78bfa",
    "lead": "#84cc16",
    "ammo": "#a3e635",
    "heavyAmmo": "#ca8a04",
    "lightAmmo": "#bef264",
    "iron": "#f97316",
    "steel": "#fb923c",
    "limestone": "#64748b",
    "concrete": "#94a3b8",
    "wood": "#06b6d4",
    "paper": "#22d3ee",
    "case1": "#ec4899",
    "case2": "#6366f1",
    "scraps": "#cbd5e1",
}

PRODUCTION_LINES = {
    "Fishery": ["fish", "cookedFish"],
    "Ranch": ["livestock", "steak"],
    "Farm": ["grain", "bread"],
    "Plantation": ["coca", "cocain"],
    "Oil Rig": ["petroleum", "oil"],
    "Lead Works": ["lead", "lightAmmo", "ammo", "heavyAmmo"],
    "Iron Works": ["iron", "steel"],
    "Quarry": ["limestone", "concrete"],
    "Lumber Mill": ["wood", "paper"],
    "Cases & Scraps": ["case1", "case2", "scraps"],
}

