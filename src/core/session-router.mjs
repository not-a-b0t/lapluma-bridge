/**
 * QQ 桥接层按会话决定策略的路由模块。
 *
 * 为什么需要这个模块（QSH_PLAN.md §3 的 P2）：
 *   桥接层过去只有一个进程级全局 `currentMode`，因此「这个群跑仿真、管理员的
 *   私聊跑 closed-agent」无法实现；而且 10k 行文件里每一处模式判断读的都是同一个
 *   可变全局。本模块把决策变成纯查表：给定一个会话 key，回答模式 / preset /
 *   模型 / 思考强度分别是什么。
 *
 * 设计约束（均为刻意选择）：
 *
 *  1. **纯函数且同步。** 不碰 fs、不读配置、不设定时器、不调 DSH。持久化与 preset
 *     *安装* 仍归桥接层所有；本模块只回答策略问题。这样它既能离线测试，又能把
 *     与安全相关的判断集中在一个可审计的地方。
 *
 *  2. **旧模式名就是内部词汇。** 四个历史名称（`chat` / `reserved` / `reserved2` /
 *     `closed-agent`）继续有效，因此引入本模块只改变「从哪里读决策」，不改变
 *     「决策是什么」。把用户可见的模式收敛为两个（`closed-agent` / `simulation`）
 *     是后续单独的一步。
 *
 *  3. **失败即关闭（fail-closed）。** key 解析不了就抛错，不取默认值；未知模式
 *     抛错；记录未*写明* preset 也抛错（`preset: null` 是已撤回的方案 A —— ADR 0003
 *     §决定 用显式的 `qsh-closed` 取代它，所以「没写 preset」现在是配置错误，
 *     而不是静默回落到这里内置的名字）；preset 不属于其模式会抛错；任何不是
 *     管理员私聊的 key 使用 `closed-agent` 都会被拒绝。这里绝不允许静默放宽权限。
 *
 *  4. **默认值永不带特权。** `defaults` 必须解析为仿真模式。`closed-agent` 只能
 *     来自管理员显式条目。
 *
 *  5. **actor 是声明，调用方必须自行认证。** `updatedBy` 记录是谁发起的变更；
 *     本模块不校验它。返回的审计事件不会在这里持久化 —— 调用方必须先把它们
 *     存盘，才能把变更视为已生效（铁律 L5）。
 */

/** 仿真是安全的默认值：不启用本地工具，受白名单约束。 */
const SIMULATION_MODES = Object.freeze(['chat', 'reserved', 'reserved2']);

/**
 * 可接受的模式拼写。
 *
 * `simulation` 是规范名称，保持其自身，不折叠进旧的 `reserved2`。折叠会让
 * `modeFor()` 返回内部旧字符串，把旧词汇重新泄漏出这一层——而这一层的存在就是
 * 为了挡住它们。旧名称继续可用，以便桥接层当前的全局设置在按会话配置改用新拼写
 * 期间仍然工作。
 */
const MODE_ALIASES = Object.freeze({
  simulation: 'simulation',
  chat: 'chat',
  reserved: 'reserved',
  reserved2: 'reserved2',
  'closed-agent': 'closed-agent',
});

/** 所有内部模式名，含仿真模式的两种拼写。 */
const ALL_MODES = Object.freeze([...SIMULATION_MODES, 'simulation', 'closed-agent']);

/**
 * 各模式允许使用的 preset。`closed-agent` 刻意只允许它自己的 closed preset；
 * 仿真模式允许仿真器 preset。其他情况一律拒绝，这样一个笔误或过期配置就无法
 * 挂上意外的工具面。
 *
 * **每种拼写对应一代 preset，这是刻意设计。** `simulation` 是 `reserved2` 的
 * 规范改名（QSH_PLAN.md §2.1），所以它承载计划安装的 QSH 名称 —— `qsh-sim` /
 * `qsh-sim-v2`（ADR 0003 §决定 第 4 点）—— 且 `[0]` 是本层默认发出的 preset，
 * 与 QSH_PLAN.md §3.1 的 `"defaults": { "mode": "simulation", "preset":
 * "qsh-sim" }` 一致。旧拼写保留今天实际安装的 preset（`qq-chat` / `qq-chat-v2`），
 * 这样 P3 改名之前写下的配置仍可加载，*并且* `reserved2 + qsh-sim` 仍会被识别为
 * 不匹配，而不是静默解析到部署从未安装的 preset。安装不同代 preset 的部署通过
 * `modePresets` 选项传入自己的表 —— 这就是两个列表都存在而不是只留一个的原因。
 */
const DEFAULT_MODE_PRESETS = Object.freeze({
  chat: Object.freeze(['qq-chat']),
  reserved: Object.freeze(['qq-chat']),
  reserved2: Object.freeze(['qq-chat-v2']),
  // `simulation` 是 `reserved2` 的规范拼写。它以规范 preset 名开头；`qq-chat-v2`
  // 继续可用，因为仍处于旧格式的桥接层为该模式实际安装的就是它。
  simulation: Object.freeze(['qsh-sim', 'qsh-sim-v2', 'qq-chat-v2']),
  'closed-agent': Object.freeze(['qsh-closed']),
});

/**
 * 由调用方提供的名称构建 模式 -> 允许的 preset 表，未提供的模式回落到默认值。
 * 安装不同 preset 的调用方传自己的表；不安装任何 preset 的调用方得到内置默认值。
 */
function buildModePresets(overrides = {}) {
  const out = {};
  for (const mode of ALL_MODES) {
    const list = overrides[mode];
    if (list === undefined) { out[mode] = DEFAULT_MODE_PRESETS[mode]; continue; }
    if (!Array.isArray(list) || list.length === 0
      || list.some((p) => typeof p !== 'string' || p.trim() !== p || p.length === 0)) {
      throw new TypeError(`presets for ${mode} must be a non-empty array of trimmed strings`);
    }
    out[mode] = Object.freeze([...list]);
  }
  return Object.freeze(out);
}

/** 旧模式 -> 规范 QSH 模式（ADR 0003 / QSH_PLAN.md §2.1）。 */
export const LEGACY_TO_CANONICAL = Object.freeze({
  chat: 'simulation',
  reserved: 'simulation',
  reserved2: 'simulation',
  'closed-agent': 'closed-agent',
  simulation: 'simulation',
});

/**
 * 各模式的能力事实。这是*对 preset 的陈述*，不是执行点：执行由 preset 的工具
 * 守卫（铁律 L7）和桥接层自己的闸门负责。放在这里是为了让路由成为回答
 * 「该模式能否使用本地工具」的唯一位置。
 */
const PERMISSIONS = Object.freeze({
  simulation: Object.freeze({ localExecution: false, localFiles: false, adminCommands: false }),
  'closed-agent': Object.freeze({ localExecution: true, localFiles: true, adminCommands: true }),
});

const own = (o, k) => Object.prototype.hasOwnProperty.call(o, k);

function isPlainObject(v) {
  return v !== null && typeof v === 'object' && !Array.isArray(v)
    && (Object.getPrototypeOf(v) === Object.prototype || Object.getPrototypeOf(v) === null);
}

/**
 * 规范化 `private:<id>` / `group:<id>`。
 * 与桥接层自身的 canonicalV2Key 保持一致：只接受 `\d+`、安全整数、非零。
 * 其他情况返回 null，便于调用方显式 fail-closed。
 */
export function canonicalConversationKey(key) {
  const m = /^(group|private):(\d+)$/.exec(String(key ?? '').trim());
  if (!m) return null;
  const id = Number(m[2]);
  if (!Number.isSafeInteger(id) || id <= 0) return null;
  return `${m[1]}:${id}`;
}

function requireKey(key) {
  const c = canonicalConversationKey(key);
  if (c === null) throw new TypeError(`Invalid conversation key: ${String(key)}`);
  return c;
}

/** ownerQQ 可以是数字或数字字符串；其他类型都是配置错误。 */
function normalizeOwnerQQ(ownerQQ) {
  if (ownerQQ === null || ownerQQ === undefined || ownerQQ === '') return null;
  const t = typeof ownerQQ;
  if (t !== 'string' && t !== 'number') {
    throw new TypeError('ownerQQ must be a positive safe integer or omitted');
  }
  const c = canonicalConversationKey(`private:${String(ownerQQ).trim()}`);
  if (c === null) throw new TypeError('ownerQQ must be a positive safe integer or omitted');
  return Number(c.slice('private:'.length));
}

function optionalText(value, field) {
  if (value === null || value === undefined) return null;
  if (typeof value !== 'string' || value.length === 0 || value.trim() !== value) {
    throw new TypeError(`${field} must be null or a non-empty trimmed string`);
  }
  return value;
}

/**
 * 把任何可接受的模式拼写映射为内部模式名。
 *
 * 严格要求字符串。`String(mode)` 会接受任何 `toString` 恰好返回别名的对象 ——
 * 例如手工编辑的 JSON 里的 `{ toString: () => 'closed-agent' }` 会选中特权模式，
 * 而不是作为类型错误被拒绝。`normalizeOwnerQQ` 必须做类型转换，因为 QQ 号
 * 合法地存在数字和字符串两种写法；模式名则只可能是字符串。
 */
export function normalizeMode(mode) {
  if (typeof mode !== 'string') {
    throw new TypeError(`Unknown mode: expected a string, got ${typeof mode}`);
  }
  const m = mode.trim();
  if (!Object.prototype.hasOwnProperty.call(MODE_ALIASES, m)) {
    throw new TypeError(`Unknown mode: ${mode}`);
  }
  return MODE_ALIASES[m];
}

/**
 * `updatedBy` 记录操作者。只有控制台和管理员的私聊命令通道可以修改策略；
 * `first-run`/`migration` 只在初始化路径上接受，绝不允许通过变更 API 传入。
 */
function requireUpdatedBy(updatedBy, ownerKey, { allowSystem = false } = {}) {
  if (updatedBy === 'console') return updatedBy;
  if (ownerKey !== null && updatedBy === `command:${ownerKey}`) return updatedBy;
  if (allowSystem && (updatedBy === 'first-run' || updatedBy === 'migration')) return updatedBy;
  throw new TypeError('updatedBy must identify console or the owner private command');
}

/**
 * 校验一条策略记录（会话条目，或 `defaults`）。
 *
 * 检查顺序有关正确性，不是风格：
 *   1. 形状与 **actor**（`updatedBy`）—— 先鉴权后看负载，这样一条既未认证又
 *      格式错误的记录会报告认证失败，而不会泄漏负载细节；
 *   2. 模式；
 *   3. preset —— 必填，且必须属于该模式；
 *   4. `closed-agent` 的边界。
 *
 * 在这里检查 `updatedBy`，是因为没有来源信息的记录不可审计；接受
 * `first-run` / `migration`，是因为它们正是
 * `createInitialConversationState` / `migrateLegacyMode` 写入返回状态的 actor ——
 * 拒绝它们的加载器将读不回本模块自己写的文件；而 `setConversation` 每次写入都会
 * 重新规范化整个状态，所以也会拒绝管理员自己早已存在的记录。
 * 拒绝*实时* actor（交互式变更）是变更 API 的职责，它在调用本模块之前会自行
 * 认证 `updatedBy`。
 */
function normalizePolicy(record, label, ownerKey, modePresets, { isDefault = false } = {}) {
  if (!isPlainObject(record)) throw new TypeError(`${label} must be an object`);
  if (!isDefault) {
    requireUpdatedBy(record.updatedBy, ownerKey, { allowSystem: true });
  }
  if (!own(record, 'mode')) throw new TypeError(`${label} requires mode`);

  const mode = normalizeMode(record.mode);

  // preset 不是可选项。ADR 0003（§决定）撤回了方案 A —— 即 `preset: null` 表示
  // 「跟随 DSH 全局默认」—— 原因正是一条不写明 preset 的策略无法审计：工具面
  // 会依赖本模块看不见的设置。因此不写 preset 的记录属于配置错误（L1 fail-closed），
  // 而不是在这里补一个默认值的邀请。
  if (!own(record, 'preset') || record.preset === null) {
    throw new TypeError(`${label} requires preset (preset: null was retired by ADR 0003)`);
  }
  if (typeof record.preset !== 'string' || !modePresets[mode].includes(record.preset)) {
    throw new TypeError(`${label} has an unknown or unsafe preset for ${mode}`);
  }
  const preset = record.preset;

  if (isDefault && mode === 'closed-agent') {
    throw new TypeError('defaults must remain simulation (closed-agent is per-conversation only)');
  }
  // 一条边界，一条消息：无论管理员未配置，还是这个 key 本就不是管理员的，
  // 拒绝 `closed-agent` 记录的理由都一样 —— 这个 key 不是管理员的私聊会话。
  // 只在第一种情况报告 "需要配置 ownerQQ"，会让同一种拒绝随部署状态不同而
  // 读成两种无关错误。
  if (mode === 'closed-agent' && label !== ownerKey) {
    throw new TypeError(ownerKey === null
      ? 'closed-agent is restricted to the owner private conversation (no ownerQQ is configured)'
      : 'closed-agent is restricted to the owner private conversation');
  }

  const normalized = { mode, preset };
  if (isDefault) {
    normalized.model = own(record, 'model') ? optionalText(record.model, `${label}.model`) : null;
    normalized.reasoningEffort = own(record, 'reasoningEffort')
      ? optionalText(record.reasoningEffort, `${label}.reasoningEffort`) : null;
    return normalized;
  }

  normalized.updatedBy = record.updatedBy;
  if (own(record, 'model')) normalized.model = optionalText(record.model, `${label}.model`);
  if (own(record, 'reasoningEffort')) {
    normalized.reasoningEffort = optionalText(record.reasoningEffort, `${label}.reasoningEffort`);
  }
  return normalized;
}

function normalizeState(state, ownerQQ, modePresets) {
  if (!isPlainObject(state) || state.version !== 1) {
    throw new TypeError('conversation state must have version 1');
  }
  const defaults = normalizePolicy(state.defaults, 'defaults', null, modePresets, { isDefault: true });
  if (!isPlainObject(state.conversations)) throw new TypeError('conversations must be an object');

  // 两遍，先查 key。`private:42` 与 `private:042` 是同一个会话，因此同时包含两者
  // 的状态无论哪个负载生效都算损坏。单独一遍检测它意味着：(a) 报错指向重复 key，
  // 而不是恰好格式错误的那个负载；(b) 结果不再依赖 JSON 的键顺序。
  const rawKeys = new Map();
  for (const rawKey of Object.keys(state.conversations)) {
    const key = requireKey(rawKey);
    if (rawKeys.has(key)) throw new TypeError(`Duplicate conversation key: ${key}`);
    rawKeys.set(key, rawKey);
  }

  const ownerKey = ownerQQ === null ? null : `private:${ownerQQ}`;
  const conversations = {};
  for (const [key, rawKey] of rawKeys) {
    conversations[key] = normalizePolicy(state.conversations[rawKey], key, ownerKey, modePresets);
  }
  return { version: 1, defaults, conversations };
}

/**
 * 构建初始会话状态。
 *
 * @param ownerQQ  管理员的 QQ；未配置时为 null/''
 * @param options.defaultMode  作为回落默认值保留的全局模式，
 *                             这样接入本模块不会改变行为
 * @param options.closedAgentEnabled  管理员私聊是否以 closed-agent 起步
 */
export function createInitialConversationState(ownerQQ, {
  defaultMode = null,
  closedAgentEnabled = true,
  modePresets,
} = {}) {
  const owner = normalizeOwnerQQ(ownerQQ);
  if (typeof closedAgentEnabled !== 'boolean') {
    throw new TypeError('closedAgentEnabled must be boolean');
  }
  const presets = modePresets ?? buildModePresets();

  // 没有显式条目的会话使用的回落模式。
  // closed-agent 绝不能作为*默认值*：它是按会话授予的特权，绝不能套用到所有
  // 通道。其他所有可接受的拼写都属于仿真模式，这里统一折叠到规范名称，
  // 使本层永远不会*输出*旧词汇（QSH_PLAN.md §3.1 写的是
  // `"defaults": { "mode": "simulation" }`）。`defaultMode` 仍会被校验：
  // 无法识别的拼写是配置错误，而不是静默回落。
  const requested = (defaultMode === null || defaultMode === undefined || defaultMode === '')
    ? null
    : normalizeMode(defaultMode);
  const safeDefault = (requested === null || requested === 'closed-agent')
    ? 'simulation'
    : LEGACY_TO_CANONICAL[requested];

  const conversations = {};
  // 当管理员已知且调用方未选择关闭时，管理员私聊以 closed-agent 起步 ——
  // 这是文档中的首次运行默认值（QSH_PLAN.md §6.2 第 3 步，「管理员模式开关，默认开启」）。
  // 预置管理员*自己的*会话，与把全局模式初始化为 closed-agent 不是一回事：
  // 它不会给其他任何通道授权。
  if (owner !== null && closedAgentEnabled) {
    conversations[`private:${owner}`] = {
      mode: 'closed-agent',
      preset: presets['closed-agent'][0],
      model: null,
      reasoningEffort: null,
      updatedBy: 'first-run',
    };
  }
  return {
    version: 1,
    defaults: {
      mode: safeDefault,
      preset: presets[safeDefault][0],
      model: null,
      reasoningEffort: null,
    },
    conversations,
  };
}

/**
 * 从单一全局模式显式迁移到按会话状态。
 * 返回调用方必须持久化的事件（本模块从不写盘）。
 */
export function migrateLegacyMode({ mode, ownerQQ, modePresets } = {}) {
  if (!ALL_MODES.includes(mode)) {
    throw new TypeError('Unknown legacy mode; refusing migration');
  }
  const owner = normalizeOwnerQQ(ownerQQ);
  const closedAgentEnabled = mode === 'closed-agent' && owner !== null;
  const state = createInitialConversationState(owner, {
    defaultMode: mode,
    closedAgentEnabled,
    modePresets,
  });
  // 迁移事件没有"静默"分支：旧写法在 `mode === 'reserved2' && owner === null` 时返回 events: []，
  // 而"老配置是二代仿真 + 从没配过 ownerQQ"恰恰是最常见的一次迁移 —— 也就是说最常见的迁移是唯一
  // 不留审计记录的那种，与本模块"caller must persist the events"的契约直接矛盾：调用方按约定落盘，
  // 却什么都落不下来，事后无法回答"这批会话的默认模式是什么时候、按哪次迁移改的"。
  // （`closedAgentEnabled === false` 这一项对 reserved2 恒为真，所以那个条件实际只是在判断 owner === null。）
  const events = [{
    type: 'legacy-mode-migrated',
    from: mode,
    to: closedAgentEnabled ? 'closed-agent for owner private; default elsewhere' : `default ${state.defaults.mode}`,
    ownerKey: closedAgentEnabled ? `private:${owner}` : null,
    reason: mode === 'closed-agent' && owner === null ? 'missing ownerQQ; downgraded' : null,
  }];
  if (closedAgentEnabled) state.conversations[`private:${owner}`].updatedBy = 'migration';
  return { state, events };
}

/**
 * 只读策略查询。每次配置变化构造一次；永不修改。
 *
 * `defaultMode` 是进程级全局模式，用于任何没有显式条目的会话。这正是它能在
 * 迁移期间作为可直接替换实现的原因：没有覆盖条目的会话行为不变。
 * 这里接受旧拼写（运行中的桥接层持久化的仍是 `reserved2`），并以规范形式存储 ——
 * 保存原始拼写会把 `reserved2` 与规范预设 `qsh-sim` 配在一起，然后在下次加载时
 * 拒绝同一份状态，也就是路由读不回自己刚写下的内容。
 */
export class SessionRouter {
  #ownerQQ;
  #defaultMode;
  #state;
  #now;
  #modePresets;

  constructor({ ownerQQ = null, defaultMode = 'reserved2', state, now = Date.now, modePresets } = {}) {
    if (typeof now !== 'function') throw new TypeError('now must be a function');
    this.#now = now;
    this.#ownerQQ = normalizeOwnerQQ(ownerQQ);
    this.#modePresets = modePresets ?? buildModePresets();

    const init = state === undefined
      ? createInitialConversationState(this.#ownerQQ, { defaultMode, modePresets: this.#modePresets })
      : state;
    // 加载即初始化路径：交给我们的状态由
    // `createInitialConversationState` / `migrateLegacyMode` 写入，其 `updatedBy`
    // 为 `first-run` / `migration` —— 见 `normalizePolicy`。
    this.#state = normalizeState(init, this.#ownerQQ, this.#modePresets);

    // 显式传入的 defaultMode 优先于持久化默认值：DSH 设置对「当前全局模式是什么」
    // 仍是权威。它无法引入特权默认值 —— `defaults` 已在上面校验，`closed-agent`
    // 在那里会被拒绝。
    const dm = normalizeMode(defaultMode);
    if (dm !== 'closed-agent') this.#state.defaults.mode = LEGACY_TO_CANONICAL[dm];
    this.#defaultMode = this.#state.defaults.mode;
  }

  get ownerQQ() { return this.#ownerQQ; }
  get defaultMode() { return this.#defaultMode; }
  /** 各模式允许的 preset，由调用方提供。 */
  get modePresets() { return this.#modePresets; }

  #auditAt() {
    const at = this.#now();
    if (!Number.isSafeInteger(at) || at < 0) {
      throw new TypeError('audit time must be a non-negative safe integer in milliseconds');
    }
    return at;
  }

  snapshot() { return structuredClone(this.#state); }

  /** 会话条目；该 key 没有显式覆盖时返回 null。 */
  overrideFor(key) {
    const canonical = requireKey(key);
    return own(this.#state.conversations, canonical) ? this.#state.conversations[canonical] : null;
  }

  /** 会话解析后的策略。默认永不返回特权模式。 */
  policyFor(key) {
    const canonical = requireKey(key);
    const record = this.#state.conversations[canonical] ?? this.#state.defaults;
    const defaults = this.#state.defaults;
    const mode = record.mode;

    // 走到这里的每条记录都显式写明了 preset —— `normalizePolicy` 会拒绝
    // `preset: null` 以及任何不属于该模式的名称 —— 所以解析只是读取，不是回落链。
    // 回落到 `modePresets[mode][0]` 对已存状态不可达，仅作为全函数守卫保留。
    const preset = own(record, 'preset') && record.preset
      ? record.preset
      : this.#modePresets[mode][0];

    return Object.freeze({
      key: canonical,
      mode,
      canonicalMode: LEGACY_TO_CANONICAL[mode],
      preset,
      model: own(record, 'model') ? record.model : defaults.model,
      reasoningEffort: own(record, 'reasoningEffort')
        ? record.reasoningEffort : defaults.reasoningEffort,
      hasOverride: own(this.#state.conversations, canonical),
    });
  }

  /**
   * 会话解析后的模式，使用**规范**拼写：
   * `'closed-agent'` | `'simulation'`。
   *
   * 旧拼写（`chat` / `reserved` / `reserved2`）只在**存储与迁移**层存在，不从这里漏出去 ——
   * 这一层的存在意义就是把旧词汇挡在里面（见 MODE_ALIASES 的说明）。旧实现返回的是内部
   * 原始拼写，于是 `reserved2` 会一路泄漏到调用方，和本文件自己的契约矛盾，
   * 也让"迁移到 simulation"这件事在对外行为上等于没发生。需要旧拼写的地方请用
   * {@link internalModeFor}。
   */
  modeFor(key) { return this.policyFor(key).canonicalMode; }

  /** `modeFor` 的同义方法，保留给按 "canonical" 语义阅读的调用点。 */
  canonicalModeFor(key) { return this.policyFor(key).canonicalMode; }

  /**
   * 内部/存储层的模式拼写（可能是 `chat` / `reserved` / `reserved2` 这类旧名）。
   * 只有迁移与"当前全局设置仍是旧名"这类兼容判断才需要它；业务代码一律用 `modeFor`。
   */
  internalModeFor(key) { return this.policyFor(key).mode; }

  presetFor(key) { return this.policyFor(key).preset; }
  modelFor(key) { return this.policyFor(key).model; }
  effortFor(key) { return this.policyFor(key).reasoningEffort; }

  permissionsFor(key) { return PERMISSIONS[this.canonicalModeFor(key)]; }

  /**
   * 该会话是否可以用其解析出的模式运行。
   *
   * `closed-agent` 只允许管理员的私聊会话使用。解析模式为 closed-agent 但 key
   * 不属于管理员的会话会被拒绝 —— 这就是 L2 边界，必须留在这里，让每个调用方
   * 都继承它。
   */
  modeAllowsKey(key) {
    const canonical = canonicalConversationKey(key);
    if (canonical === null) return false;
    if (this.modeFor(canonical) !== 'closed-agent') return true;
    return this.#ownerQQ !== null && canonical === `private:${this.#ownerQQ}`;
  }

  /** 策略的稳定标识；变化即意味着会话必须重建。 */
  policyFingerprint(key) {
    const { mode, preset, model, reasoningEffort } = this.policyFor(key);
    return JSON.stringify([mode, preset, model, reasoningEffort, this.#ownerQQ]);
  }

  /**
   * 设置覆盖条目。`updatedBy` 必须来自已完成认证的层。
   * 调用方必须持久化返回的 auditEvent（铁律 L5）。
   */
  setConversation(key, record) {
    const canonical = requireKey(key);
    const ownerKey = this.#ownerQQ === null ? null : `private:${this.#ownerQQ}`;
    // 这是关键而非冗余：*实时* actor 在这里认证。下面的 `normalizeState` 接受
    // `first-run`/`migration`，因为它必须能重读初始化阶段已写入的记录，所以
    // 拒绝这两类 actor —— 以及「先报 actor 失败、再报负载失败」的顺序 ——
    // 必须发生在这里。
    requireUpdatedBy(record?.updatedBy, ownerKey, { allowSystem: false });

    const before = this.policyFor(canonical);
    const beforeFp = this.policyFingerprint(canonical);
    const hadOverride = own(this.#state.conversations, canonical);

    const candidate = {
      ...this.#state,
      conversations: { ...this.#state.conversations, [canonical]: record },
    };
    const next = normalizeState(candidate, this.#ownerQQ, this.#modePresets);
    const at = this.#auditAt();
    this.#state = next;

    const after = this.policyFor(canonical);
    const changedKeys = beforeFp === this.policyFingerprint(canonical) ? [] : [canonical];
    return Object.freeze({
      key: canonical,
      changedKeys,
      auditEvent: Object.freeze({
        type: 'conversation-set',
        key: canonical,
        updatedBy: next.conversations[canonical].updatedBy,
        at,
        // 完整的解析后策略，而不是只有本模块恰好比较的字段：审计轨迹要回答
        // 「变更时这个会话用的是哪个 preset」，而 `canonicalMode`/`hasOverride`
        // 正是读者否则得自行重构的部分。
        before,
        after,
        hadOverride,
        policyChanged: changedKeys.length > 0,
      }),
    });
  }

  /** 删除覆盖条目，使会话回落到默认值。 */
  deleteConversation(key, { updatedBy } = {}) {
    const canonical = requireKey(key);
    const ownerKey = this.#ownerQQ === null ? null : `private:${this.#ownerQQ}`;
    const actor = requireUpdatedBy(updatedBy, ownerKey, { allowSystem: false });

    const before = this.policyFor(canonical);
    const beforeFp = this.policyFingerprint(canonical);
    const hadOverride = own(this.#state.conversations, canonical);

    const conversations = { ...this.#state.conversations };
    delete conversations[canonical];
    const next = normalizeState({ ...this.#state, conversations }, this.#ownerQQ, this.#modePresets);
    const at = this.#auditAt();
    this.#state = next;

    const after = this.policyFor(canonical);
    const changedKeys = beforeFp === this.policyFingerprint(canonical) ? [] : [canonical];
    return Object.freeze({
      key: canonical,
      changedKeys,
      auditEvent: Object.freeze({
        type: 'conversation-deleted',
        key: canonical,
        updatedBy: actor,
        at,
        before,
        after,
        hadOverride,
        noOp: !hadOverride,
        policyChanged: changedKeys.length > 0,
      }),
    });
  }
}
