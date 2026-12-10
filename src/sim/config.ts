// Global simulation constants and tuning. All time values are simulation seconds
// unless suffixed with "Min" (game minutes). One sim-second == one game-minute.

export const SIM_DT = 1 / 20;            // fixed timestep (s)
/** Poses the manoeuvre searches of all plans worked out over several steps (Vehicle.planPaced) may check in one step,
 *  together (left off at the next pose expanded past it): a step's planning is bounded by it, not by how hard a way
 *  is to find (docs/PERFORMANCE.md P6). */
export const PLAN_BUDGET = 4000;
export const GAME_MIN_PER_SIM_S = 1;     // clock: 1 sim second = 1 game minute
/**
 * Time scale: sim seconds per game minute (1 sim second = 15 game seconds). Physical motion (walking,
 * driving, hoists, cranes, buckets) runs at real speed in sim seconds; process times (work items, curing,
 * lead times, wages) are game minutes, read from World.gm.
 */
export const TS = 4;
export const DAY_S = 24 * 60 * TS;       // sim seconds per game day

export const TILE = 4;                   // road tile size (m)
export const MAP = { x0: -104, z0: -84, x1: 104, z1: 84 };
export const ROAD_W = (MAP.x1 - MAP.x0) / TILE;   // 52
export const ROAD_H = (MAP.z1 - MAP.z0) / TILE;   // 42
export const LOT = { x0: -64, z0: -44, x1: 64, z1: 44 };
export const GRID_W = LOT.x1 - LOT.x0;   // 128 cells of 1 m
export const GRID_H = LOT.z1 - LOT.z0;   // 88

export const LANE_OFFSET_CITY = 1.9;
export const LANE_OFFSET_SITE = 1.5;

/** 'erector': the tower-crane erection crew, a subcontract that comes for each crane job and leaves (not hired in the
 *  sandbox, so not in TRADES). */
export type Trade = 'laborer' | 'rebar' | 'carpenter' | 'concrete' | 'facade' | 'mep' | 'erector';
export const TRADES: Trade[] = ['laborer', 'rebar', 'carpenter', 'concrete', 'facade', 'mep'];
export const TRADE_LABEL: Record<Trade, string> = {
  laborer: '普工', rebar: '鋼筋工', carpenter: '模板工', concrete: '混凝土工', facade: '外牆工', mep: '水電工', erector: '塔吊安裝工',
};

export type Material = 'rebar' | 'formwork' | 'facade' | 'mep' | 'blocks';
export const MATERIALS: Material[] = ['rebar', 'formwork', 'facade', 'mep', 'blocks'];
export const MATERIAL_LABEL: Record<Material, string> = {
  rebar: '鋼筋', formwork: '模板', facade: '外牆板', mep: '機電材料', blocks: '建材',
};
export const MATERIAL_UNIT: Record<Material, string> = {
  rebar: '捆', formwork: '組', facade: '板', mep: '箱', blocks: '棧板',
};
/** Purchase price per unit. */
export const MATERIAL_COST: Record<Material, number> = {
  rebar: 1900, formwork: 950, facade: 4200, mep: 2600, blocks: 900,
};
/** Units per delivery truck. */
export const DELIVERY_SIZE: Record<Material, number> = {
  rebar: 6, formwork: 6, facade: 6, mep: 6, blocks: 8,
};

export const CONCRETE_COST_M3 = 130;
export const MIXER_CAPACITY = 9;         // m3
export const PUMP_RATE = 0.2;            // m3 per sim second
export const DUMP_FEE = 260;
export const SOIL_FEE = 480;             // one truckload of bought-in backfill soil, delivered
export const TRUCK_SOIL_CAP = 12;        // m3
export const BUCKET_VOL = 2.0;           // m3 per excavator bucket
export const LOADER_BUCKET = 3.0;

/** Day wage, paid for every day a worker comes to site (a night shift is paid as another day at NIGHT_WAGE_FACTOR). */
export const WAGE_PER_DAY: Record<Trade, number> = {
  laborer: 260, rebar: 360, carpenter: 360, concrete: 340, facade: 400, mep: 420, erector: 0,
};
/**
 * Tower-crane work, paid as subcontracts when each job starts (the erection crew's wages are included; docs/TOWER_CRANE.md
 * §8): erection / dismantling, a jacking per section added or removed, a tie installed or removed, an internal climb.
 * Crane parts (sections, ties, climbing gear) are rented and paid when delivered; transport per truck.
 */
export const CRANE_FEE = {
  found: 42000, erect: 68000, dismantle: 52000, jackSection: 3200, tie: 9800, untie: 6200, climb: 14000,
  sectionRent: 1800, tieRent: 5200, climbGear: 9600, truck: 1400, patch: 900, closure: 2600,
} as const;
export const NIGHT_WAGE_FACTOR = 1.3;
export const RECRUIT_FEE = 600;

export type MachineKind =
  | 'towerCrane' | 'mobileCrane' | 'excavator' | 'bulldozer' | 'loader' | 'dumpTruck'
  | 'mixer' | 'pump' | 'forklift' | 'roller' | 'pileRig' | 'flatbed' | 'hoist' | 'elevator' | 'car';
export const MACHINE_LABEL: Record<MachineKind, string> = {
  towerCrane: '塔式起重機', mobileCrane: '移動式起重機', excavator: '挖土機', bulldozer: '推土機',
  loader: '輪式裝載機', dumpTruck: '砂石車', mixer: '預拌混凝土車', pump: '混凝土泵浦車',
  forklift: '堆高機', roller: '壓路機', pileRig: '履帶式鑽掘機', flatbed: '平板貨車', hoist: '施工電梯', elevator: '建物電梯', car: '市區車輛',
};
/** Rental per game hour (charged while on site, after the prepaid minimum). */
export const MACHINE_RENT: Partial<Record<MachineKind, number>> = {
  towerCrane: 160, mobileCrane: 140, excavator: 110, bulldozer: 95, loader: 85, dumpTruck: 70,
  pump: 150, forklift: 40, roller: 65, pileRig: 175, hoist: 30,
};
/** Minimum rental period (game minutes), prepaid on hire. */
export const MIN_RENT_MIN = 4 * 60;
export const MACHINE_DEPLOY_FEE: Partial<Record<MachineKind, number>> = {
  mobileCrane: 6000, excavator: 4500, bulldozer: 3500, loader: 3000, dumpTruck: 1500,
  pump: 5000, forklift: 1200, roller: 2500, pileRig: 6500,
};

/** Clock time (game minutes after midnight) at which every scenario starts: 08:40 of its first day. */
export const START_MIN = 8 * 60 + 40;
export const WORK_START_MIN = 6 * 60 + 30;  // 06:30
export const WORK_END_MIN = 21 * 60 + 30;   // 21:30
export const LUNCH_START_MIN = 12 * 60;
export const LUNCH_END_MIN = 12 * 60 + 45;

// Cure times (sim seconds == game minutes)
export const CURE_BLINDING = 120;            // blinding set enough to lay rebar on
export const CURE_COLUMN = 120;
export const CURE_SLAB_SET = 240;          // slab can be worked on top of
export const CURE_SLAB_STRIP = 520;        // shores can be removed
export const CURE_RAFT = 240;
export const CURE_WALL = 180;

export const WIND_CRANE_LIMIT = 13;        // m/s
/** Tower-crane erection, jacking, ties and dismantling stop above this wind (Beaufort 4); a section or a tie part
 *  already under way is finished and bolted first (docs/TOWER_CRANE.md §5). */
export const WIND_JACK_LIMIT = 8.3;        // m/s
