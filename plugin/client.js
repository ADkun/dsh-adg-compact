window.__ModuleLoader__.load({
  id: "dsh-adg-compact",
  factory: (require) => {
    const React = require("react");
    const h = React.createElement;
    // The composer wraps its dock in a container-type:inline-size box, which is a
    // containing block for fixed descendants: a "fixed" panel drawn inside it lands
    // in that box's coordinates and stretches the page. So the panel goes out to
    // document.body through a portal. react-dom may be absent (the Node tests load
    // this file with React stubbed and no DOM), hence the guard.
    let ReactDOM = null;
    try { ReactDOM = require("react-dom"); } catch (error) { ReactDOM = null; }
    const NS = "dsh-adg-compact";
    const inject = ["slots", "locale", "configForms", "remote", "remote.session"];

    // One row per Remote namespace: its methods, their parameters and how an
    // answer is unwrapped. The contribution descriptor, the injected handle and
    // the callable a dock receives are all derived from this table - write a
    // namespace once and none of its four descriptions can drift from the rest.
    // Every result is src-json; a parameterised method still needs a strict codec
    // (the Gateway rejects the whole namespace without one), and its wire is the
    // Host method's own parameter name. The zod factory stays lazy: tests have none.
    const remoteParam = (name, symbol, create, jsonSchema) => {
      const codec = { mode: "strict", typeSymbol: NS + "#" + symbol, create, jsonSchema };
      return { name, wire: name, source: "json", codec, strictCodec: codec };
    };
    const REMOTE_SEATS = {
      adgcUpdate: { methods: [
        { name: "status" },
        { name: "checkUpdate" },
        { name: "downloadCore" },
        { name: "installUpdate" },
      ] },
      adgcNews: { methods: [
        { name: "latest", unwrap: newsTableOf },
      ] },
      adgcStats: { methods: [
        { id: "stats", name: "latest", unwrap: statsTableOf },
      ] },
      adgcCleanup: { methods: [
        { id: "cleanupRun", name: "run", parameters: [
          remoteParam("days", "cleanupDays", () => require("zod").number().int().min(0), { type: "integer", minimum: 0 }),
        ] },
      ] },
      adgcHealth: { methods: [
        { id: "healthSnapshot", name: "snapshot" },
        { id: "healthRefresh", name: "refresh", parameters: [
          remoteParam("findings", "healthFindings", () => require("zod").string(), { type: "string" }),
        ] },
      ] },
      adgcIdle: { methods: [
        { id: "idleLatest", name: "latest", unwrap: idleTableOf },
        { id: "idleDismiss", name: "dismiss", parameters: [
          remoteParam("sessionId", "idleSession", () => require("zod").string(), { type: "string" }),
        ], unwrap: (answer) => answer.value === true },
      ] },
      adgcSkills: { methods: [
        { id: "skills", name: "list" },
      ] },
      adgcSkillMute: { methods: [
        { id: "mutePlan", name: "plan", parameters: [
          remoteParam("sessionId", "muteSession", () => require("zod").string(), { type: "string" }),
        ], unwrap: mutePlanOf },
        { id: "muteSet", name: "mute", parameters: [
          remoteParam("sessionId", "muteSession", () => require("zod").string(), { type: "string" }),
          remoteParam("name", "muteName", () => require("zod").string(), { type: "string" }),
          remoteParam("muted", "mutedFlag", () => require("zod").boolean(), { type: "boolean" }),
        ], unwrap: mutePlanOf },
        { id: "muteClear", name: "clear", parameters: [
          remoteParam("sessionId", "muteSession", () => require("zod").string(), { type: "string" }),
        ], unwrap: mutePlanOf },
        { id: "muteDrop", name: "drop", parameters: [
          remoteParam("sessionId", "muteSession", () => require("zod").string(), { type: "string" }),
          remoteParam("name", "muteName", () => require("zod").string(), { type: "string" }),
        ], unwrap: mutePlanOf },
        { id: "muteUndrop", name: "undrop", parameters: [
          remoteParam("sessionId", "muteSession", () => require("zod").string(), { type: "string" }),
          remoteParam("name", "muteName", () => require("zod").string(), { type: "string" }),
          remoteParam("wasMuted", "wasMutedFlag", () => require("zod").boolean(), { type: "boolean" }),
        ], unwrap: mutePlanOf },
      ] },
    };
    const REMOTE_CONTRIBUTION = {
      package: NS,
      descriptors: Object.keys(REMOTE_SEATS).flatMap((namespace) => REMOTE_SEATS[namespace].methods.map((method) => ({
        id: NS + "#" + (method.id || method.name),
        service: namespace,
        namespace,
        method: method.name,
        invocation: { kind: "direct" },
        parameters: method.parameters || [],
        result: { mode: "src-json" },
      }))),
    };

    /**
     * One namespace handle: get() is the live service, subscribe() follows its
     * attach/detach, and the generated methods call through the answer envelope
     * (value or null). Callers write neither existence guards nor try/catch.
     */
    function createRemoteSeat(namespace) {
      const definition = REMOTE_SEATS[namespace];
      let remote;
      const listeners = new Set();
      const seat = {
        get: () => remote,
        subscribe: (listener) => { listeners.add(listener); return () => listeners.delete(listener); },
      };
      seat.call = async (method, ...args) => {
        const entry = definition.methods.find((item) => item.name === method);
        if (!entry || !remote || typeof remote[method] !== "function") return null;
        try {
          const answer = await remote[method](...args);
          if (!answer || answer.ok !== true) return null;
          if (typeof entry.unwrap === "function") return entry.unwrap(answer);
          return answer.value === undefined ? null : answer.value;
        } catch (error) { return null; }
      };
      seat.attach = (next) => {
        remote = next;
        for (const listener of listeners) listener();
      };
      for (const entry of definition.methods) seat[entry.name] = (...args) => seat.call(entry.name, ...args);
      return seat;
    }

    const zh = {
      nav: "上下文折叠",
      title: "上下文折叠",
      desc: "把一段已结束的对话折成一条笔记、原文留在本地归档；工具吐出太长的结果就地掐短。六个工具：fold / unfold / recall / budget / delay / stash。",
      folding: "折叠",
      slimming: "工具结果减重",
      idle: "闲置折叠",
      storage: "存放位置",
      skill: "技能重注入",
      reinjectSkills: "折叠后重注入 skill",
      reinjectSkillsHint: "每次折叠后，把这次折叠拿走的 skill 正文（用户主动调用或模型加载的）自动补回上下文，免得折叠后忘了它的内容。它是「粘性」的：只要加载过，之后每次折叠都会留在场，直到会话结束或被条数上限挤掉。关掉 = 不补。默认开。注意：默认三开关全开且条数不限时，skill 正文会在每次折叠后再喂一次摘要器，长会话请留意 token 成本，可用「最多重注入条数」截断。",
      reinjectUserSkills: "重注入用户调用的 skill",
      reinjectUserSkillsHint: "补回你通过 /名称 主动调用的 skill。关闭则只补模型加载的。默认开。",
      reinjectModelSkills: "重注入模型加载的 skill",
      reinjectModelSkillsHint: "补回模型通过 skill 工具加载的 skill（含 run_code / PTC 里的加载）。关闭则只补用户调用的。默认开。",
      reinjectSkillsMax: "最多重注入条数",
      reinjectSkillsMaxHint: "每个会话最多补回多少条「不同的」skill（去重后计数）。超限时按：用户调用的优先、其中取最早；余下名额给模型加载的、取最新。0 = 不限。默认 0。",
      reinjectSkillsBlocklist: "不重注入的 skill",
      reinjectSkillsBlocklistHint: "选中的 skill 折叠后一律不再补回。像 /bro 这种只作用当轮的一次性 skill，补回来会被模型误当成一次新指令、打断正在做的事——把它加进这里即可。名字精确匹配、不区分大小写；也支持手动输入列表里没有的名字。多选：从框的空白处或空着的搜索框里按住拖动可框选一片，Ctrl+点 加选或减选一个；搜索框空着时 Ctrl+A 全选、Backspace/Delete 删除选中、Ctrl+C / Ctrl+V 复制粘贴、Ctrl+Z 撤销、Ctrl+Shift+Z 重做；搜索框里有字时这些键都归输入框。",
      skillBlockSearch: "搜索 skill…",
      skillBlockEmpty: "没有匹配的 skill",
      skillBlockNone: "当前不屏蔽任何 skill",
      skillBlockCount: "已屏蔽 {n} 个 · 共 {m} 个可加载 skill",
      skillBlockAdd: "添加「{name}」",
      skillBlockMissing: "目录中已不存在",
      skillBlockLoading: "正在读取 skill 目录…",
      skillBlockUnavailable: "读不到 skill 目录，仍可手动输入名字。",
      skillBlockRemove: "移除",
      skillBlockClose: "收起",
      skillBlockSelected: "已选中 {n} 项 · Backspace 删除 · Ctrl+C 复制 · Ctrl+A 全选 · Ctrl+Z 撤销",
      skillSourceUser: "用户",
      skillSourceBundled: "内置",
      skillSourceProject: "项目",
      skillSourceOther: "其它",
      enabled: "启用",
      enabledHint: "关掉后工具仍在，但不再自动减重、不再提醒。",
      protectMessages: "保护最近消息条数",
      protectMessagesHint: "最近的这么多条消息不折，不管它们有多大（工具结果、harness 注入的消息也各算一条）。软保护：到强制折叠阈值时自动让位。填 0 = 不按条数保护，只剩最新那条 user 消息。默认 0。",
      minFoldTokens: "折叠下限（token）",
      minFoldTokensHint: "这段小于这个数就不值得花一次模型调用去折。",
      slimThresholdTokens: "减重门槛（token）",
      slimThresholdTokensHint: "工具结果超过这么多 token 才掐；报错的、退出码非零的、检索类结果永远不动。默认 8192。",
      slimSkipTools: "免减重工具列表",
      slimSkipToolsHint: "这些工具的结果原样透传：不裁剪、不暂存、不加任何标记。逗号分隔、不区分大小写；留空 = 不额外豁免任何工具。本就受保护、不用写进来的：本插件自己的 fold / unfold / recall / budget / delay / stash、skill（它加载整份任务指令，要整份读到）、报错与非零退出的结果，检索类（名字含 search / recall / find / grep），以及非文本结果。别和下面的「免暂存工具列表」混：那个仍会裁剪、只是不存原文（read 给文件行号与 offset 的重读提示，其余工具只提示重跑收窄），这个是完全不碰。",
      slimSpillSkipTools: "免暂存工具列表",
      slimSpillSkipToolsHint: "这些工具的输出被裁剪后不暂存原文（如 read、glob：源头就在本地——read 的提示直接给文件行号与 offset，其余工具只提示重跑、收窄范围）。逗号分隔；留空 = 全都不跳过（全部暂存）。默认：read、glob。注意：行内字符截断（单行过长或超宽结构被字符级切）无论如何都会暂存原文，不受这个列表影响——这里只免除整行省略的暂存。",
      noticeStep: "未折叠时的再提醒间隔（token）",
      noticeStepHint: "上一档提醒之后一直不折，就每再涨这么多升一档、措辞一次比一次直白（但都不会让你收工）。填 0 = 自动（一个软提醒阈值）；填得再大也会被压到不超过它。它只决定提醒之间的疏密，不改变第一档何时出现。",
      advanced: "高级",
      advancedHint: "默认不建议开启，仅供特殊场景。展开后可调整保护窗口、再提醒间隔与压缩预算的尾部比例。",
      halfForcedRatio: "半强制提醒阈值（占窗口 %）",
      halfForcedRatioHint: "阶梯第二档（半强制）的阈值，与软提醒配合：默认 60%（另有上限 30 万 token），到了就在该阈值发半强制提醒，其后每再涨一个步距升一档强制；两个值都填 0 = 关掉这一档，第二次提醒落在「软提醒首次阈值 + 一个步距」。T2 一旦算出来 > 0 就永远算半强制点：高于软提醒首次阈值时先软后它；不高于软提醒首次阈值（或软提醒为 0 = 关）时软提醒不生效，到了 T2 第一声就是半强制提醒（Reminder 1 (half-forced)），此时这个周期没有 delay。高于强制折叠阈值的档永远不会轮到；低于最小可折叠量会被抬到 minFoldTokens。",
      halfForcedCeiling: "半强制提醒阈值上限（token）",
      halfForcedCeilingHint: "与上一项合成同一个半强制阈值：取「窗口×百分比」与该上限的较小者，填 0 = 该值不参与；窗口未知或只填上限时用这个绝对上限；同样受 minFoldTokens 地板约束。默认 300000（30 万 token）。",
      softGrowthRatio: "软提醒首次阈值（占窗口 %）",
      softGrowthRatioHint: "软提醒（第一档）第一次触发所需的增长量占窗口的比例（默认 30%），另有上限，且不低于最小可折叠量；填 0 = 不启用软提醒（此时第一声就是半强制提醒，不能 delay）。用它 delay 之后，下一次就是半强制提醒。",
      softGrowthCeiling: "软提醒阈值上限（token）",
      softGrowthCeilingHint: "软提醒首次阈值按比例算出来也不会超过这个值；窗口未知时就用这个值兜底。",
      forceFoldAt: "强制折叠阈值（占窗口 %）",
      forceFoldAtHint: "用量到了这个比例就不再问模型，插件自己折一次（先归档，仍可 unfold）。默认 80%；填 100 等于关掉强制折叠——窗口占用永远到不了 100%。",
      thresholdRatio: "压缩引擎阈值（占窗口 %）",
      thresholdRatioHint: "宿主经官方 ctx.compaction 接口请求压缩时（当前活路是 /compact；压力接口供外部宿主），用量到这个比例就折一次（先归档，仍可 unfold）。默认 80%；与强制折叠阈值独立；retainRatio 必须小于它，否则压缩预算不成立。",
      retainRatio: "保留尾部比例（占消息预算 %）",
      retainRatioHint: "向平台报告压缩预算时，扣除模型预留输出后保留的尾部比例；只用于预算对齐，实际折叠区间由内核规划器决定。",
      instructionDiff: "指令文件变更发 diff",
      instructionDiffHint: "AGENTS.md 这类指令文件改了一行，宿主会整份重发一遍。开着的话只发相对上次发过的那份的改动（行级 diff，前后各三行上下文）——省的是每一次改动，不是某一次。以下情况照旧发全文：本会话第一次见到某份文件、那份注入被折叠吞掉、文件本身很小、一次改动大到 diff 不划算；进程重启后也先退回一次全文。默认开。",
      instructionResyncEvery: "每连发几次 diff 补一次全文",
      instructionResyncEveryHint: "连着发了这么多次 diff 之后，补发一次完整正文，给模型一次对齐的机会，免得一串 diff 越叠越偏；任何一次全文（含改动过大退回的）都从头计数。0 = 不补发（默认）。",
      idleFoldMode: "闲置折叠模式",
      idleFoldModeHint: "关 = 不折叠；闲置预热折叠 = 会话闲置一段时间后，趁缓存还没过期先折一次（默认叫主会话模型用 fold 工具折；下一项可改成由插件直接发起）；闲置唤醒冷折叠 = 会话静默超过这段时间，下次唤醒时先用便宜模型冷折一次。三种只能选一种，默认关。",
      idleFoldMode_off: "关",
      idleFoldMode_warm: "闲置预热折叠",
      idleFoldMode_cold: "闲置唤醒冷折叠",
      idleFoldAfterMinutes: "闲置时间（分钟）",
      idleFoldAfterMinutesHint: "会话闲置多久后触发。从上一轮 turn/end 起算，回合进行中不计时。两种模式共用；选了模式就必须填（整数，最小 1）。",
      idleFoldWarmTrigger: "预热折叠由谁发起",
      idleFoldWarmTriggerHint: "只对闲置预热折叠有效：会话模型发起会多花一轮前台往返，换来模型自己挑 focus；插件直接发起与 /hotfold 空输入等价，失败只记日志。",
      idleFoldWarmTrigger_session: "会话模型发起（默认）",
      idleFoldWarmTrigger_direct: "插件直接发起",
      idleFoldIncludeSubagents: "也预热子代理会话",
      idleFoldIncludeSubagentsHint: "只对闲置预热折叠有效：默认不预热子代理会话；勾上后，子代理会话也按同样的闲置时间预热（所有层级都算）。",
      idleWarnWarm: "必须设成你确定上游 TTL 还没过期的时间，最好略短于 TTL，让折叠赶在缓存过期之前发生。",
      idleWarnCold: "必须设成你确定上游 TTL 已经过期的时间，不能设得过短。",
      idleFoldMinutesRequired: "选了闲置折叠模式，就得填「闲置时间（分钟）」（最小 1）。",
      idleWarning: "「闲置预热折叠」时缓存已失效，建议降低「闲置时间」，使其于缓存过期之前触发。",
      idleWarningDetail: "缓存命中率 {actual}%，期望 {expected}%，此前均值 {mean}%。",
      idleWarningDismiss: "关闭提示",
      contextLines: "recall 上下文行数",
      contextLinesHint: "recall 命中行前后各带几行。",
      summaryModel: "摘要用模型",
      summaryModelHint: "只用于冷折叠（包括热路走不通时的回退）。默认跟随会话：缓存还有效时前缀能命中，没必要换模型。",
      summaryProvider: "服务商",
      summaryModelId: "模型",
      modelMissing: "（已不在模型列表）",
      summaryEffort: "摘要思考档位",
      summaryEffortHint: "只用于冷折叠。固定七档；模型只支持其中一部分时取最接近的一档，同样接近取更低那档。默认 minimal；留空：选了摘要模型就用 low（思考常常比模型本身更贵），没选模型就跟随会话。",
      summaryBudgetPercent: "折叠输出上限（占被折段 %）",
      summaryBudgetPercentHint: "折叠输出的笔记最多用到被折段这么多 token（默认 50%），不设下限也不设上限。它只是防止后台折叠模型陷入死循环、无限输出的上限，不是要求写多长——模型按该写的写、写完就停。",
      followSession: "跟随会话",
      catalogLoading: "正在读取模型列表…",
      catalogFailed: "读不到模型列表，仍可跟随会话。",
      filterBox: "筛选{what}",
      noMatch: "没有匹配项。",
      providerMissing: "（已不在服务商列表）",
      providersFailed: "这些服务商的模型列表读不到：{list}",
      listSep: "、",
      noteLanguage: "笔记语言",
      noteLanguageHint: "zh 或 en；留空按被折内容自动判断。",
      binary: "内核二进制路径",
      binaryHint: "留空自动找：插件包内 bin/、源码构建的 target/{release,debug}、PATH 上的 adgc。它会先被复制到 ~/.dsh/state/dsh-adg-compact/bin 再运行。改这一项要重新加载插件才生效。",
      archive: "归档目录",
      archiveHint: "留空 = ~/.dsh/state/dsh-adg-compact/archive（SQLite 索引 + zstd 正文）。改这一项要重新加载插件才生效。",
      save: "保存",
      saving: "保存中…",
      discard: "放弃修改",
      restoreDefaults: "还原默认",
      restoreConfirm: "再点一次：把默认值填进下方表单",
      restoreDone: "已填入默认值，按「保存」生效",
      restoreSame: "已填入默认值：与当前一致，无需保存",
      loading: "正在加载配置…",
      unavailable: "该插件当前未加载，暂时无法配置。",
      readOnly: "本部署的设置为只读。",
      saveFailed: "没有接受这些值，已保留供你修改。",
      saved: "已保存",
      invalidNumber: "请填一个不小于 {min} 的整数。",
      integerRequired: "请填整数，不要小数。",
      numberRequiredOff: "这一项不能留空；不想启用就填 0。",
      numberRequiredMin: "这一项不能留空；最小 {min}。",
      invalidPercent: "请填 {min} 到 {max} 之间的百分比。",
      newsWorking: "正在折叠对话",
      newsMessages: "{messages} 条消息",
      newsAbout: "约 {tokens} token",
      newsFolded: "已折叠 {messages} 条消息",
      newsTokens: "{before} → {after} token",
      newsNothing: "这次没折成",
      newsReason: "：{reason}",
      newsUnchanged: "对话未改动",
      newsElapsed: "已 {sec} 秒",
      newsCacheHit: "缓存 {rate}%",
      newsDismiss: "关闭",
      newsCost: "新输入 {input} · 命中 {cache} · 写出 {write} · 输出 {out}",
      newsRouteWarm: "热路：前缀原样重放",
      newsRouteCold: "冷路：只发规则、被折段与要求",
      newsTook: "耗时 {sec} 秒",
      newsBlock: "块 {block}，unfold 可取回原文",
      newsTurns: "第 {from}–{to} 轮",
      statsFolds: "折 {count}",
      statsSlims: "裁 {count}",
      statsSaved: "压 {tokens}",
      statsDetail: "折叠省 {fold} · 削瘦省 {slim} · 裁 {segments} 段（有损 {lossy}）",
      skillMuteTitle: "本会话技能补回白名单",
      skillMuteCount: "{n} 条",
      skillMuteEmpty: "本会话还没有用过 skill",
      skillMuteFilter: "筛名字",
      skillMuteNoMatch: "没有匹配的名字",
      skillMuteAlready: "已在上下文",
      skillMutePending: "待补回",
      skillMuteSkipped: "本轮没轮到",
      skillMuteBlocked: "已屏蔽",
      skillMuteMuted: "已屏蔽 {n} 项",
      skillMuteNone: "没有屏蔽任何 skill",
      skillMuteReset: "全部恢复",
      skillMuteDrop: "从列表移除 {name}（重新加载后会再出现；不删已在上下文的正文）",
      skillMuteDropped: "已移除 {name}",
      skillMuteUndo: "撤销",
      skillMuteNote: "取消勾选则停止该技能的自动补回，重勾恢复；× 把该技能移出名单，若重新被用户或模型加载会再次出现",
      skillMuteOff: "重注入已在设置里关闭",
      skillMuteUnknown: "这个会话的名单暂时取不到，稍后再打开",
      skillMuteWriteFailed: "这次没写进去，再点一次；一直不行多半是内核比插件旧（看输入框上方那条提示）",
      skillMuteStrip: "折叠账本 · 点开看本会话的技能补回白名单",
      skillMuteUser: "用户 /调用",
      skillMuteModel: "模型加载",
      updateTitle: "更新与内核",
      updatePlugin: "插件版本",
      updateCheck: "检查更新",
      updateChecking: "正在检查…",
      updateUpToDate: "已是最新版本",
      updateAvailable: "发现新版本 v{version}",
      updateNow: "更新到 v{version}",
      updateInstalling: "正在下载并安装…",
      updateDone: "已更新到 v{version}，请重启 DSH 生效。",
      updateDevHint: "当前是本地开发链接，请在源码目录用 git 更新。",
      updateFailed: "更新插件失败：{reason}",
      checkFailed: "检查更新失败：{reason}",
      coreTitle: "内核",
      coreMissing: "未检测到内核二进制",
      coreDownload: "下载内核",
      coreUpdate: "更新内核",
      coreDownloading: "正在下载内核…",
      coreStale: "内核过期，应为 v{version}",
      corePinned: "内核路径由配置固定，请更新那个文件，或清空「内核二进制路径」",
      coreUnknown: "读不出内核版本",
      coreReload: "重载 DSH 后可见内核版本",
      coreBusy: "内核文件正被另一个进程占用（还有别的 DSH 在跑同一份内核），关掉它再试",
      coreNoTakeover: "已下载 v{version}，但当前解析到的是 {path}，没有顶替",
      coreNoRelease: "v{version} 还没有发布，暂时下不到这一版的内核",
      coreNoReleasePlain: "查不到任何已发布的版本",
      coreNoNetwork: "连不上 GitHub，这次没能完成；网络通了再试一次",
      coreRateLimited: "GitHub 限流了这台机器，稍后再试一次",
      coreSourceConfig: "配置指定",
      coreSourceBuild: "本地构建",
      coreSourceDebug: "本地调试构建",
      coreSourcePackaged: "包内自带",
      coreSourceDownloaded: "设置页下载",
      coreSourcePath: "系统 PATH",
      coreSlotPath: "下载会落在这里：{path}",
      coreDone: "内核已更新，下一次调用即换用新内核。",
      coreFailed: "下载失败：{reason}",
      coreUnsupported: "当前平台没有预编译内核。",
      kernelMissing: "内核未安装：折叠与减重都要靠它，点「安装」下载一次，装完下一次调用即生效。",
      kernelStale: "内核过期：当前 v{version}，应为 v{expected}，点「更新」换上新的，下一次调用即生效。",
      kernelInstall: "安装",
      kernelUpdate: "更新",
      kernelInstalled: "内核已安装，下一次调用即生效。",
      kernelFailed: "安装失败：{reason}",
      kernelFailedPlain: "安装失败，宿主日志里有原因。",
      kernelInstalling: "正在安装内核：装完下一次调用即生效。",
      updateRetry: "重试",

      cleanupTitle: "清理",
      cleanupDays: "清理 n 天前（天）",
      cleanupDaysHint: "只清工具输出暂存（tool_spill）里超过 n 天的原始文本；同时会删除所有已经从本地删除的会话对应的归档数据（折叠原文 blocks、台账、状态与它们的暂存）——已删会话对应的数据也会被删除。填 0 = 清掉全部工具输出暂存。",
      cleanupButton: "立即清理",
      cleanupConfirm: "再点一次确认",
      cleanupRunning: "正在清理…",
      cleanupDone: "已清理 {sessions} 个已删会话、{spills} 段暂存、{blocks} 个折叠块，释放 {freed}",
      cleanupSkipped: "（没找到会话目录，本次只按天数清暂存，未动已删会话数据）",
      cleanupFailed: "清理失败：{reason}",
      cleanupInvalid: "请填一个不小于 0 的整数天数",
      healthTitle: "健康检查",
      healthDesc: "只读检查：宿主与浏览器两侧的接线此刻是否还在——事件、服务、槽位、Remote、内核。不下载、不修复、不改配置，也不发起模型调用；打开这一节时自动做一次完整检查。",
      healthRun: "重新检查",
      healthRunning: "正在检查…",
      healthFailed: "检查没跑完：{reason}",
      healthNoService: "没有连上健康检查服务（adgcHealth 未接入）：这一节本身读不到结论。",
      healthSummary: "总状态：{overall}（异常 {bad} 项 · 正常 {good} 项 · 尚未验证 {pending} 项）",
      healthActual: "实际",
      healthLoses: "你失去了什么",
      healthFix: "怎么办",
      healthPending: "尚未验证",
      healthPendingNote: "「尚未验证」不是故障：被动计数在本次插件加载以来还没等到该事件触发，不拉低总状态。",
      healthNone: "没有异常项",
      healthOkLine: "正常 {count} 项：{titles}",
      healthReportPath: "报告：{path}",
      healthReportMissing: "报告：本次没写出来（宿主日志里有原因）",
      healthReportHint: "可把这份文档交给 Agent，按报告修复。",
      healthStatusOk: "正常",
      healthStatusDegraded: "部分降级",
      healthStatusFailed: "失效",
      healthStatusUnknown: "无法判定",
      healthStatusUnverified: "尚未验证",
      healthDock: "健康检查：{n} 项失效（{first}）· 打开 设置 → 上下文折叠 → 健康检查 看报告",
      health_hostVersion: "宿主版本",
      health_hostVersionLoses: "宿主版本变了以后，事件名、服务名、槽位名都可能跟着变；本清单只对它验证过的那一版逐项核过。",
      health_hostVersionFix: "把报告贴进 GitHub Issue，等插件针对这个宿主版本重新验证。",
      health_configSchema: "配置表单与配置键",
      health_configSchemaLoses: "未知配置键会被静默忽略，你改的值不生效；schema 生成不出来时设置页就没有可编辑的表单。",
      health_configSchemaFix: "按「实际」里的键名删掉未知配置键；表单缺失就把宿主版本贴进 Issue。",
      health_tools: "六个工具",
      health_toolsLoses: "工具没注册上，模型就完全看不到它：折叠、取回原文、检索、预算与 delay 会消失。",
      health_toolsFix: "看「实际」里的错误原文；宿主接口变了就等插件适配，之后重载插件（新会话或重启 dsh）再看。",
      health_events: "三个事件钩子",
      health_eventsLoses: "事件名被改名时监听永不触发：工具结果减重、提醒阶梯、指令 diff 都会悄悄不干活。",
      health_eventsFix: "正常用一次会话（发一条消息、调一次工具）后再点「重新检查」；仍是尚未验证就把报告贴进 Issue。",
      health_commands: "折叠命令",
      health_commandsLoses: "/hotfold 与 /coldfold 打不出来；六工具与自动折叠不受影响。",
      health_commandsFix: "宿主本来没有命令注册表的话这一项不影响其余功能；以前能用就把「实际」的错误原文贴进 Issue。",
      health_remotes: "Remote 服务（宿主提供）",
      health_remotesLoses: "更新卡、折叠状态条、会话台账、清理面板都读不到数据。",
      health_remotesFix: "看「实际」里每个服务的错误；宿主接口变了就把报告贴进 Issue。",
      health_compaction: "压缩引擎接缝",
      health_compactionLoses: "宿主 /compact 与外部压缩引擎驱动的折叠不可用；六工具与自动行为照常。",
      health_compactionFix: "确认宿主 npm 树里有这个接缝包；登记失败就把「实际」的错误原文贴进 Issue。",
      health_services: "宿主服务形状",
      health_servicesLoses: "量不到 token 就没有提醒与强制折叠；llm.stream 不在就折不出摘要；pluginManager 不在则认不出 link: 安装。",
      health_servicesFix: "看「实际」缺的是哪个方法；这是宿主 API 变更，等插件适配或把报告贴进 Issue。",
      health_kernel: "内核",
      health_kernelLoses: "内核不可用或自检失败时，折叠与工具结果减重都用不了。",
      health_kernelFix: "在设置页的更新卡点「安装内核」/「更新内核」；自检失败就把「实际」里的路径、版本与 sha256 贴进 Issue。",
      health_clientSlots: "客户端槽位",
      health_clientSlotsLoses: "对应界面不出现：设置区、导航图标、插件行或包配置页，或输入框上下的四条状态条。",
      health_clientSlotsFix: "看「实际」缺的是哪个座位；宿主改了槽位名或参数形状的话，把报告贴进 Issue 并等插件适配。",
      health_clientRemotes: "客户端 Remote 接入",
      health_clientRemotesLoses: "界面永远读不到数据：更新卡、状态条、台账、清理面板与健康检查自己都会空着。",
      health_clientRemotesFix: "看「实际」缺的是哪个命名空间；宿主 Gateway 协议变了就把报告贴进 Issue。",
      health_clientConfigForms: "配置表单接入",
      health_clientConfigFormsLoses: "设置页没有可编辑的表单（健康检查与清理面板仍在）。",
      health_clientConfigFormsFix: "宿主若改了 configForms 的接口名或形状，把报告贴进 Issue。",
      health_clientLocale: "界面词典",
      health_clientLocaleLoses: "界面只能显示键名，设置导航里的标签也会变成键名。",
      health_clientLocaleFix: "宿主若改了 locale.register 的形状，把报告贴进 Issue。",
    };
    const en = {
      nav: "Context folding",
      title: "Context folding",
      desc: "Fold a finished stretch of conversation into one note while the originals stay searchable, and cut oversized tool results in place. Six tools: fold / unfold / recall / budget / delay / stash.",
      folding: "Folding",
      slimming: "Tool results",
      idle: "Idle folding",
      storage: "Storage",
      skill: "Skill re-injection",
      reinjectSkills: "Re-inject skills after folding",
      reinjectSkillsHint: "After every fold, splice back the skill bodies the fold just removed (skills the user invoked, or the model loaded) so a long task never forgets a procedure two folds later. It is sticky: once loaded, a skill stays present after every fold until the session ends or the count cap evicts it. Off = do not re-inject. Default on. Note: with all three switches on and the cap unlimited, a skill's body is fed to the summariser again on every fold - watch token cost on long sessions, or cap it with 'Max skills to re-inject'.",
      reinjectUserSkills: "Re-inject user-invoked skills",
      reinjectUserSkillsHint: "Splice back skills the user invoked with /name. Off leaves the model-loaded ones only. Default on.",
      reinjectModelSkills: "Re-inject model-loaded skills",
      reinjectModelSkillsHint: "Splice back skills the model loaded through the skill tool (including loads inside run_code / PTC). Off leaves the user-invoked ones only. Default on.",
      reinjectSkillsMax: "Max skills to re-inject",
      reinjectSkillsMaxHint: "How many distinct skills (counted after de-duplication) to keep per session. Over the cap: user-invoked first, earliest of those; the rest of the slots go to model-loaded, latest first. 0 = unlimited. Default 0.",
      reinjectSkillsBlocklist: "Skills never to re-inject",
      reinjectSkillsBlocklistHint: "Selected skills are never spliced back after a fold. A one-shot skill like /bro belongs to its turn; re-injected, the model reads it as a fresh instruction and stops what it was doing. Add such skills here. Names match exactly, case-insensitive; you can also type a name that is not in the list. Selecting several: drag across the empty space of the box or from the empty search box to band-select a run, Ctrl+click adds or removes one; with the search box empty, Ctrl+A selects all, Backspace/Delete removes the selected, Ctrl+C / Ctrl+V copy and paste, Ctrl+Z undoes and Ctrl+Shift+Z redoes; while the search box holds text those keys belong to the input box.",
      skillBlockSearch: "Search skills…",
      skillBlockEmpty: "No matching skills",
      skillBlockNone: "Nothing blocked",
      skillBlockCount: "{n} blocked · {m} loadable skills",
      skillBlockAdd: "Add \"{name}\"",
      skillBlockMissing: "not in catalog",
      skillBlockLoading: "Reading the skill directory…",
      skillBlockUnavailable: "No skill directory; you can still type names.",
      skillBlockRemove: "Remove",
      skillBlockClose: "Done",
      skillBlockSelected: "{n} selected · Backspace deletes · Ctrl+C copies · Ctrl+A selects all · Ctrl+Z undoes",
      skillSourceUser: "user",
      skillSourceBundled: "built-in",
      skillSourceProject: "project",
      skillSourceOther: "other",
      enabled: "Enabled",
      enabledHint: "When off, the tools stay but nothing is trimmed and nothing is announced.",
      protectMessages: "Protected recent messages",
      protectMessagesHint: "This many newest messages stay whole, however large they are - a tool result and a message the harness injected each count as one. Soft: a forced fold drops this window. 0 means no message protection; only the newest user message stays. Default 0.",
      minFoldTokens: "Fold floor (tokens)",
      minFoldTokensHint: "A span below this is not worth a model call.",
      slimThresholdTokens: "Trim threshold (tokens)",
      slimThresholdTokensHint: "Tool results above this are cut; errors, non-zero exits and recall-like output never are. Default 8192.",
      slimSkipTools: "Tools exempt from slimming",
      slimSkipToolsHint: "These tools' results pass through exactly as produced: no cut, no spill, no markers. Comma-separated, case-insensitive; blank means nothing extra is exempt. Already protected, so no need to list: the plugin's own fold / unfold / recall / budget / delay / stash, skill (it loads a whole task instruction, read in full), failing and non-zero-exit results, recall-like names (search / recall / find / grep), and non-text results. Not to be confused with 'Tools kept out of spill' below: those are still trimmed and only not archived (read gets a re-read hint with file lines and offset, other tools just say to run narrower); these are not touched at all.",
      slimSpillSkipTools: "Tools kept out of spill",
      slimSpillSkipToolsHint: "These tools' outputs are trimmed but never spilled (e.g. read, glob: the source is local - read's hint names the file lines and offset, other tools just say to run narrower). Comma-separated; blank means no tool is skipped (everything spills). Default: read, glob. Note a character-level cut (an over-long line or too-wide structure) is always spilled regardless of this list - this only skips spilling whole-line elisions.",
      noticeStep: "Re-remind step while unfolded (tokens)",
      noticeStepHint: "After a reminder, each further step of growth earns the next, firmer rung - none of them asks you to stop working. 0 = one soft threshold; anything larger is clamped to it. It sets only the spacing between reminders, not when the first one fires.",
      advanced: "Advanced",
      advancedHint: "Not recommended by default - special cases only. Expand to adjust the protected window, the re-remind step and the retained tail share.",
      halfForcedRatio: "Half-forced reminder threshold (% of window)",
      halfForcedRatioHint: "The ladder's second (half-forced) threshold, working with the soft reminder. Default 60% (with a 300k-token ceiling): the half-forced reminder fires at that threshold and every further step of growth earns a forced one; 0 in both boxes turns the rung off, so the second reminder lands one step after the soft first threshold. A threshold above zero is always a rung: above the soft first threshold the soft reminder comes first; at or below it (or when the soft reminder is 0 = off) the soft reminder has no effect and the half-forced reminder is the first one at this threshold (Reminder 1 (half-forced)); there is no delay in that cycle. A value above the forced-fold threshold never gets a turn; anything below the minimum foldable size is floored at minFoldTokens.",
      halfForcedCeiling: "Half-forced reminder threshold ceiling (tokens)",
      halfForcedCeilingHint: "Combines with the percentage above into one half-forced threshold: the smaller of window x percentage and this ceiling; 0 means it does not participate. With an unknown window, or when only the ceiling is set, this absolute cap is used (also floored at minFoldTokens). Default 300000 (300k tokens).",
      softGrowthRatio: "Soft reminder first threshold (% of window)",
      softGrowthRatioHint: "The growth (share of the window) at which the first (soft) reminder fires - default 30% - with a ceiling, and a floor at the minimum foldable size. 0 turns the soft reminder off (the half-forced reminder is then first, and there is no delay). After one delay, the next reminder is half-forced.",
      softGrowthCeiling: "Soft reminder ceiling (tokens)",
      softGrowthCeilingHint: "The soft first threshold, from the share above, never exceeds this many tokens; when the window is unknown, this value is the anchor.",
      forceFoldAt: "Forced fold threshold (% of window)",
      forceFoldAtHint: "At this share the plugin stops asking and folds once itself (archive first, still reversible with unfold). Default 80%; 100 turns forced folding off, since usage never reaches the whole window.",
      thresholdRatio: "Compaction engine threshold (% of window)",
      thresholdRatioHint: "When the host asks for compaction through the official ctx.compaction seam (today /compact; the pressure interface is for external hosts), fold once usage reaches this share (archive first, still reversible with unfold). Default 80%; independent of the forced fold threshold; retainRatio must stay below it or the compaction budget does not hold.",
      retainRatio: "Retained tail share (% of message budget)",
      retainRatioHint: "The tail share kept when reporting the compaction budget to the platform, after the model's reserved output; budget alignment only - the folded range itself is chosen by the kernel planner.",
      instructionDiff: "Send instruction changes as a diff",
      instructionDiffHint: "When an instruction file such as AGENTS.md changes, the host re-sends the whole of it. With this on, only the change against the copy last sent goes out (a line diff, three lines of context) - what this saves is every edit, not any single one. The whole body is still sent when this session has not shown that file yet, when a fold swallowed its injection, when the file is small, or when one edit rewrites most of it; a restart falls back to one whole send too. Default on.",
      instructionResyncEvery: "Resend the whole file every N diffs",
      instructionResyncEveryHint: "After this many diffs in a row, send the whole body once more so a chain of diffs cannot drift. Any whole send - including one a big edit forced - starts the count over. 0 = never (the default).",
      idleFoldMode: "Idle folding mode",
      idleFoldModeHint: "Off = no idle fold; Idle pre-warm fold = after the session is idle for a while and the cache has not expired, it folds once (by default the main session model is asked to call the fold tool; the next setting can make the plugin fold directly); Idle wake cold fold = after a long silence, the next wake folds once with the cheaper model (cold path). Choose one; default Off.",
      idleFoldMode_off: "Off",
      idleFoldMode_warm: "Idle pre-warm fold",
      idleFoldMode_cold: "Idle wake cold fold",
      idleFoldAfterMinutes: "Idle time (minutes)",
      idleFoldAfterMinutesHint: "How long a session must sit idle before this triggers. Counted from the last turn/end; not counted while a turn runs. Shared by both modes; required when a mode is selected (whole number, at least 1).",
      idleFoldWarmTrigger: "Who starts the warm fold",
      idleFoldWarmTriggerHint: "For Idle pre-warm fold only: the session model costs one extra foreground turn and picks the focus itself; the plugin folds directly - the request /hotfold makes with no focus - and a failure is only logged.",
      idleFoldWarmTrigger_session: "Session model (default)",
      idleFoldWarmTrigger_direct: "Plugin, directly",
      idleFoldIncludeSubagents: "Also pre-warm subagent sessions",
      idleFoldIncludeSubagentsHint: "For Idle pre-warm fold only: subagent sessions are skipped by default; when checked they are pre-warmed at the same idle time too (at every level).",
      idleWarnWarm: "Only set a time you are sure the upstream TTL has not expired yet - preferably a little shorter than the TTL, so the fold lands before the cache expires.",
      idleWarnCold: "Only set a time you are sure the upstream TTL has already expired - never set it too short.",
      idleFoldMinutesRequired: "Idle time (minutes) is required when an idle folding mode is selected (minimum 1).",
      idleWarning: "Idle pre-warm folding: the cache has expired. Lower Idle time so it triggers before the cache expires.",
      idleWarningDetail: "Cache hit rate {actual}%, expected {expected}%, previous average {mean}%.",
      idleWarningDismiss: "Dismiss this warning",
      contextLines: "recall context lines",
      contextLinesHint: "Lines of context on each side of a recall hit.",
      summaryModel: "Summariser model",
      summaryModelHint: "Only the cold fold uses this, including the fallback when the warm path cannot be built (no routed model can be read). The default follows the session: while the cache is warm the prefix is a hit, so there is nothing to gain by switching.",
      summaryProvider: "Provider",
      summaryModelId: "Model",
      modelMissing: " (no longer in the model list)",
      summaryEffort: "Summariser effort",
      summaryEffortHint: "Only the cold fold uses this. Seven fixed levels; a model that publishes only some of them gets the nearest, the lower of two equally near. Default minimal; left empty: low when a summariser model is chosen (thinking often costs more than the model), and the session's own level when none is.",
      summaryBudgetPercent: "Fold output cap (% of span)",
      summaryBudgetPercentHint: "The folded note may take up to this share of the span's tokens (default 50%), with no floor or ceiling. It is a cap against a summariser looping into endless output, not an aim: the model writes what is true and stops.",
      followSession: "Follow the session",
      catalogLoading: "Reading the model list…",
      catalogFailed: "No model list available; following the session still works.",
      filterBox: "Filter {what}",
      noMatch: "Nothing matches.",
      providerMissing: " (no longer a provider)",
      providersFailed: "No model list from {list}",
      listSep: ", ",
      noteLanguage: "Note language",
      noteLanguageHint: "zh or en; blank detects from the folded text.",
      binary: "Kernel binary",
      binaryHint: "Blank auto-detects: the plugin's bin/, a source build under target/{release,debug}, then PATH. It is copied to ~/.dsh/state/dsh-adg-compact/bin before it runs. A change here needs a plugin reload.",
      archive: "Archive directory",
      archiveHint: "Blank = ~/.dsh/state/dsh-adg-compact/archive (SQLite index plus zstd payloads). A change here needs a plugin reload.",
      save: "Save",
      saving: "Saving…",
      discard: "Discard",
      restoreDefaults: "Restore defaults",
      restoreConfirm: "Click again: fill the form below with the defaults",
      restoreDone: "Defaults filled in - press Save to apply",
      restoreSame: "Defaults filled in - nothing differs, nothing to save",
      loading: "Loading configuration…",
      unavailable: "This plugin is not loaded right now, so it cannot be configured.",
      readOnly: "These settings are read-only in this deployment.",
      saveFailed: "The deployment did not accept these values; they were left for you to correct.",
      saved: "Saved",
      invalidNumber: "Enter a whole number of at least {min}.",
      integerRequired: "Enter a whole number, not a decimal.",
      numberRequiredOff: "This one cannot be empty; enter 0 to turn it off.",
      numberRequiredMin: "This one cannot be empty; the minimum is {min}.",
      invalidPercent: "Enter a percentage between {min} and {max}.",
      newsWorking: "Folding this conversation",
      newsMessages: "{messages} messages",
      newsAbout: "about {tokens} tokens",
      newsFolded: "Folded {messages} messages",
      newsTokens: "{before} → {after} tokens",
      newsNothing: "Nothing folded this time",
      newsReason: ": {reason}",
      newsUnchanged: "the conversation is unchanged",
      newsElapsed: "{sec}s",
      newsCacheHit: "cache {rate}%",
      newsDismiss: "Dismiss",
      newsCost: "new input {input} · cache read {cache} · cache write {write} · output {out}",
      newsRouteWarm: "warm: the prefix was replayed as it was",
      newsRouteCold: "cold: rules, the folded stretch and the ask only",
      newsTook: "took {sec}s",
      newsBlock: "block {block}; unfold brings the original back",
      newsTurns: "turns {from}–{to}",
      statsFolds: "fold {count}",
      statsSlims: "trim {count}",
      statsSaved: "saved {tokens}",
      statsDetail: "folds saved {fold} · trims saved {slim} · {segments} cuts ({lossy} lossy)",
      skillMuteTitle: "Skill re-injection whitelist",
      skillMuteCount: "{n}",
      skillMuteEmpty: "No skill has been loaded in this session yet",
      skillMuteFilter: "Filter names",
      skillMuteNoMatch: "No name matches",
      skillMuteAlready: "In context",
      skillMutePending: "Next step",
      skillMuteSkipped: "Not this round",
      skillMuteBlocked: "Muted",
      skillMuteMuted: "{n} muted",
      skillMuteNone: "Nothing muted",
      skillMuteReset: "Restore all",
      skillMuteDrop: "Remove {name} from the list (reappears when loaded again; keeps any body already in context)",
      skillMuteDropped: "Removed {name}",
      skillMuteUndo: "Undo",
      skillMuteNote: "Unticking stops auto re-injection for that skill and re-ticking restores it; × removes the skill from the list, and it reappears if you or the model load it again.",
      skillMuteOff: "Re-injection is off in settings",
      skillMuteUnknown: "This session's ledger is unavailable right now. Open it again in a moment.",
      skillMuteWriteFailed: "That did not save. Try again; if it keeps failing the kernel is probably older than the plugin (see the line above the composer).",
      skillMuteStrip: "Session ledger · open the skill re-injection whitelist for this session",
      skillMuteUser: "Loaded by you",
      skillMuteModel: "Loaded by the model",
      updateTitle: "Updates and kernel",
      updatePlugin: "Plugin version",
      updateCheck: "Check for updates",
      updateChecking: "Checking…",
      updateUpToDate: "Up to date",
      updateAvailable: "Version v{version} is available",
      updateNow: "Update to v{version}",
      updateInstalling: "Downloading and installing…",
      updateDone: "Updated to v{version}; restart DSH to use it.",
      updateDevHint: "This profile links a local working copy; update it with git in that directory.",
      updateFailed: "Could not update the plugin: {reason}",
      checkFailed: "Could not check for updates: {reason}",
      coreTitle: "Kernel",
      coreMissing: "No kernel binary found",
      coreDownload: "Download kernel",
      coreUpdate: "Update kernel",
      coreDownloading: "Downloading the kernel…",
      coreStale: "Kernel is older than the plugin; it should be v{version}",
      corePinned: "The kernel path is fixed by your config; update that file or clear \"Kernel binary\".",
      coreUnknown: "The kernel does not report a version",
      coreReload: "Reload DSH to see the kernel version",
      coreBusy: "The kernel file is held by another process (another DSH runs the same kernel); close it and try again",
      coreNoTakeover: "Downloaded v{version}, but {path} still wins; nothing was replaced",
      coreNoRelease: "v{version} is not published yet, so this release's kernel cannot be downloaded",
      coreNoReleasePlain: "No published release could be found",
      coreNoNetwork: "Could not reach GitHub; this could not finish. Try again when the network is back",
      coreRateLimited: "GitHub is rate-limiting this machine; try again in a while",
      coreSourceConfig: "set in config",
      coreSourceBuild: "local build",
      coreSourceDebug: "local debug build",
      coreSourcePackaged: "shipped in the package",
      coreSourceDownloaded: "downloaded here",
      coreSourcePath: "on PATH",
      coreSlotPath: "A download lands here: {path}",
      coreDone: "Kernel updated; the next call uses it.",
      coreFailed: "Download failed: {reason}",
      coreUnsupported: "There is no prebuilt kernel for this platform.",
      kernelMissing: "Kernel not installed: folding and trimming run in it - click Install once and the next call uses it.",
      kernelStale: "Kernel out of date: v{version} runs here, the plugin wants v{expected} - click Update and the next call uses it.",
      kernelInstall: "Install",
      kernelUpdate: "Update",
      kernelInstalled: "Kernel installed; the next call uses it.",
      kernelFailed: "Install failed: {reason}",
      kernelFailedPlain: "Install failed; the host log has the reason.",
      kernelInstalling: "Installing the kernel; the next call will use it.",
      updateRetry: "Retry",
      cleanupTitle: "Cleanup",
      cleanupDays: "Clean older than (days)",
      cleanupDaysHint: "Deletes tool-output spill originals older than this many days; it also removes every archive row (folded blocks, ledger, state and their spills) belonging to sessions already deleted on this machine - the data of deleted sessions is deleted too. 0 clears all spill.",
      cleanupButton: "Clean now",
      cleanupConfirm: "Click again to confirm",
      cleanupRunning: "Cleaning…",
      cleanupDone: "Cleaned {sessions} deleted sessions, {spills} spills and {blocks} folded blocks, freed {freed}",
      cleanupSkipped: " (no session folder found: only spills were cleaned)",
      cleanupFailed: "Cleanup failed: {reason}",
      cleanupInvalid: "Enter a whole number of days, 0 or more.",
      healthTitle: "Health check",
      healthDesc: "A read-only check of the wiring between this plugin and the Host on both sides - events, services, slots, Remotes, kernel. It downloads nothing, repairs nothing, changes no setting and calls no model; a full check runs when this section opens.",
      healthRun: "Check again",
      healthRunning: "Checking…",
      healthFailed: "The check did not finish: {reason}",
      healthNoService: "The health service (adgcHealth) is not connected, so this section has no verdict to show.",
      healthSummary: "Overall: {overall} ({bad} abnormal · {good} normal · {pending} unverified)",
      healthActual: "Actual",
      healthLoses: "What you lose",
      healthFix: "What to do",
      healthPending: "Not verified yet",
      healthPendingNote: "Not verified is not a fault: the passive counter has not seen that event since this plugin loaded. It does not lower the overall state.",
      healthNone: "No abnormal items",
      healthOkLine: "Normal: {count} - {titles}",
      healthReportPath: "Report: {path}",
      healthReportMissing: "Report: not written this time (the Host log has the reason)",
      healthReportHint: "You can hand this document to an Agent and have it repair by the report.",
      healthStatusOk: "OK",
      healthStatusDegraded: "Degraded",
      healthStatusFailed: "Failed",
      healthStatusUnknown: "Cannot judge",
      healthStatusUnverified: "Not verified",
      healthDock: "Health check: {n} failed ({first}) - open Settings → Context folding → Health check for the report",
      health_hostVersion: "Host version",
      health_hostVersionLoses: "A changed Host can rename events, services and slots; this checklist has only been verified against the one version it names.",
      health_hostVersionFix: "Put the report in a GitHub issue and wait for the checklist to be verified against this Host version.",
      health_configSchema: "Config form and keys",
      health_configSchemaLoses: "An unknown config key is silently ignored, so the value you set never applies; without the schema the settings page has no editable form.",
      health_configSchemaFix: "Delete the unknown keys named under Actual; if the form is missing, put the Host version in an issue.",
      health_tools: "The six tools",
      health_toolsLoses: "An unregistered tool is invisible to the model: fold, unfold, recall, budget and delay disappear.",
      health_toolsFix: "Read the error under Actual; if the Host interface changed, wait for the plugin to adapt and reload it (new session or restart dsh).",
      health_events: "The three event hooks",
      health_eventsLoses: "A renamed event never fires and never reports: trimming, the reminder ladder and the instruction diff quietly stop working.",
      health_eventsFix: "Run one normal session (send a message, call a tool) and check again; still unverified means the Host never fires that event - put the report in an issue.",
      health_commands: "Fold commands",
      health_commandsLoses: "/hotfold and /coldfold cannot be typed; the six tools and automatic folding are unaffected.",
      health_commandsFix: "If the Host has no command registry this item costs nothing; if it used to work, put the error under Actual in an issue.",
      health_remotes: "Remote services (Host side)",
      health_remotesLoses: "The update card, the fold banner, the session ledger and the cleanup panel read no data.",
      health_remotesFix: "Read each service's error under Actual; if the Host interface changed, put the report in an issue.",
      health_compaction: "Compaction seam",
      health_compactionLoses: "Folding driven by the Host's /compact or another engine is unavailable; the six tools and automatic behaviour still work.",
      health_compactionFix: "Check that the Host's npm tree carries the seam package; if registration failed, put the error under Actual in an issue.",
      health_services: "Host service shapes",
      health_servicesLoses: "Without token measurement there is no reminder or forced fold; without llm.stream no summary can be written; without pluginManager a link: install is misread.",
      health_servicesFix: "See which method is missing under Actual; this is a Host API change - wait for the plugin to adapt or put the report in an issue.",
      health_kernel: "Kernel",
      health_kernelLoses: "Without a working kernel, folding and tool-result trimming are both unavailable.",
      health_kernelFix: "Use Install kernel / Update kernel on the settings card; if selftest fails, put the path, version and sha256 from Actual in an issue.",
      health_clientSlots: "Client slots",
      health_clientSlotsLoses: "The matching surface does not appear: the settings section, the nav icon, the plugin-row or bundle config page, or the rows above and below the composer.",
      health_clientSlotsFix: "See which seat is missing under Actual; if the Host renamed a slot or changed its options, put the report in an issue.",
      health_clientRemotes: "Client Remote access",
      health_clientRemotesLoses: "The UI never gets data: the update card, the status rows, the ledger, the cleanup panel and this check itself all stay empty.",
      health_clientRemotesFix: "See which namespace is missing under Actual; if the Host Gateway protocol changed, put the report in an issue.",
      health_clientConfigForms: "Config form access",
      health_clientConfigFormsLoses: "The settings page has no editable form (the health check and the cleanup panel still work).",
      health_clientConfigFormsFix: "If the Host changed configForms, put the report in an issue.",
      health_clientLocale: "UI dictionaries",
      health_clientLocaleLoses: "The UI can only show key names, including the settings nav label.",
      health_clientLocaleFix: "If the Host changed locale.register, put the report in an issue.",
    };

    // The seven names the Host understands, least to greatest. Shown verbatim:
    // they are the contract, not a menu that changes with the model.
    const EFFORTS = ["none", "minimal", "low", "medium", "high", "xhigh", "max"];

    // <config-fields:begin>
    const GROUPS = [
      {
        label: "folding",
        fields: [
          { key: "minFoldTokens", kind: "number", default: "8000", min: 100 },
          { key: "softGrowthRatio", kind: "percent", default: "30", min: 0 },
          { key: "softGrowthCeiling", kind: "number", default: "80000", min: 1000 },
          { key: "halfForcedRatio", kind: "percent", default: "60", min: 0 },
          { key: "halfForcedCeiling", kind: "number", default: "300000", min: 0 },
          { key: "forceFoldAt", kind: "percent", default: "80", min: 1 },
          { key: "noteLanguage", kind: "text", default: "" },
          { key: "summaryBudgetPercent", kind: "number", default: "50", min: 1 },
        ],
      },
      {
        label: "skill",
        fields: [
          { key: "reinjectSkills", kind: "bool", default: true },
          { key: "reinjectUserSkills", kind: "bool", default: true },
          { key: "reinjectModelSkills", kind: "bool", default: true },
          { key: "reinjectSkillsMax", kind: "number", default: "0", min: 0 },
          { key: "reinjectSkillsBlocklist", kind: "text", default: "" },
        ],
      },
      {
        label: "slimming",
        fields: [
          { key: "slimThresholdTokens", kind: "number", default: "8192", min: 200 },
          { key: "slimSkipTools", kind: "text", default: "" },
          { key: "slimSpillSkipTools", kind: "text", default: "read, glob" },
          { key: "contextLines", kind: "number", default: "5", min: 0 },
        ],
      },
      {
        label: "idle",
        fields: [
          { key: "idleFoldMode", kind: "choice", default: "off", options: ["off","warm","cold"] },
          { key: "idleFoldAfterMinutes", kind: "number", default: "", min: 1, optional: true },
          { key: "idleFoldWarmTrigger", kind: "choice", default: "session", options: ["session","direct"] },
          { key: "idleFoldIncludeSubagents", kind: "bool", default: false },
          { key: "summaryModel", kind: "model", default: "" },
          { key: "summaryEffort", kind: "effort", default: "minimal" },
        ],
      },
      {
        label: "storage",
        fields: [
          { key: "binary", kind: "text", default: "" },
          { key: "archive", kind: "text", default: "" },
        ],
      },
      {
        label: "advanced",
        fields: [
          { key: "protectMessages", kind: "number", default: "0", min: 0 },
          { key: "noticeStep", kind: "number", default: "0", min: 0 },
          { key: "thresholdRatio", kind: "percent", default: "80", min: 1 },
          { key: "retainRatio", kind: "percent", default: "16", min: 1 },
          { key: "instructionDiff", kind: "bool", default: true },
          { key: "instructionResyncEvery", kind: "number", default: "0", min: 0 },
        ],
      },
    ];
    const FIELDS = GROUPS.reduce((all, group) => all.concat(group.fields), [{ key: "enabled", kind: "bool", default: true }]);
    // <config-fields:end>

    // The Advanced block starts collapsed; its expand state is a module-level flag so
    // it survives the settings card unmounting and remounting during a DSH session -
    // the "kept for the life of DSH" behaviour, without persisting to disk.
    let ADVANCED_OPEN = false;

    function norm(value, kind) {
      if (kind === "bool") return value === true || value === "true";
      // A share of the window is stored as 0.8 and shown as 80.
      if (kind === "percent") {
        // Two decimals, the same resolution save() writes: a share stored as 0.102
        // has to read back as 10.2, or retyping what the box shows would count as
        // a change and quietly drop the fraction.
        const share = Number(value);
        return Number.isFinite(share) ? String(Math.round(share * 10000) / 100) : "";
      }
      if (value === undefined || value === null) return "";
      return String(value);
    }
    // The form side arrives in display units already; norm() scales a stored
    // share x100. Normalising both sides would scale the display side twice -
    // retyping what the form shows would read as a change and every save would
    // rewrite the percent keys. A share compares its shown number against the
    // stored share scaled; the other kinds round-trip through norm() unchanged.
    function same(display, stored, kind) {
      if (kind === "percent") {
        // One grid for all three: norm() shows the share on a 0.01 percentage
        // point grid, save() writes on it, and this compares on it - so a stored
        // value off the grid (a hand-edited config) is not a change either, and a
        // typed 80.001 cannot read as a change while writing back the old 0.8.
        const shown = Math.round(Number(display) * 100);
        const share = Math.round(Number(stored) * 10000);
        return Number.isFinite(shown) && Number.isFinite(share) && shown === share;
      }
      return norm(display, kind) === norm(stored, kind);
    }

    // An optional number has no default: its empty box and the stored 0 both mean
    // "not set". Any other empty box is compared by same().
    function sameField(field, display, stored) {
      if (field.optional && String(display).trim() === '' && (stored === undefined || stored === null || Number(stored) === 0)) return true;
      // A typed number below the floor is never "unchanged", even when the stored
      // 0 is the unset sentinel: let save() reach its min check and say so.
      if (field.optional && String(display).trim() !== '' && field.min !== undefined && Number(display) < field.min) return false;
      return same(display, stored, field.kind);
    }

    const s = {
      root: { display: "grid", gap: "14px", maxWidth: "720px" },
      head: { display: "grid", gap: "4px" },
      identity: { display: "flex", alignItems: "flex-start", gap: "12px" },
      headText: { display: "grid", gap: "4px", minWidth: "0" },
      title: { fontSize: "13px", fontWeight: 600, color: "var(--dsw-alias-label-primary)" },
      desc: { fontSize: "12px", lineHeight: "1.6", color: "var(--dsw-alias-label-tertiary)" },
      group: { display: "grid", gap: "10px", padding: "12px", border: "1px solid var(--dsw-alias-border-l4)", borderRadius: "var(--dsw-radius-md)", background: "var(--dsw-alias-bg-layer-2)" },
      groupTitle: { fontSize: "11px", letterSpacing: "1px", color: "var(--dsw-alias-label-tertiary)" },
      field: { display: "grid", gap: "3px" },
      label: { fontSize: "12px", fontWeight: 500, color: "var(--dsw-alias-label-secondary)" },
      labelRow: { display: "flex", alignItems: "center", gap: "5px" },
      // The explanation lives behind a question mark: the form reads as labels and
      // inputs, and the long version is one hover away.
      hintWrap: { position: "relative", display: "inline-flex", alignItems: "center" },
      hintButton: { boxSizing: "border-box", width: "14px", height: "14px", padding: 0, display: "inline-flex", alignItems: "center", justifyContent: "center", fontSize: "10px", lineHeight: "1", cursor: "help", color: "var(--dsw-alias-label-tertiary)", background: "transparent", border: "1px solid var(--dsw-alias-border-l4)", borderRadius: "50%" },
      bubble: { position: "absolute", top: "20px", left: "-6px", zIndex: 30, width: "260px", padding: "8px 10px", fontSize: "11px", lineHeight: "1.6", textAlign: "left", whiteSpace: "normal", color: "var(--dsw-alias-hovercard-label-secondary)", background: "var(--dsw-alias-hovercard-bg)", border: "1px solid var(--dsw-alias-border-l4)", borderRadius: "var(--dsw-radius-md)", boxShadow: "var(--dsw-shadow-lv2)" },
      subLabel: { fontSize: "11px", color: "var(--dsw-alias-label-tertiary)" },
      input: { boxSizing: "border-box", width: "100%", padding: "6px 9px", fontSize: "12px", fontFamily: "var(--dsw-font-family)", color: "var(--dsw-alias-label-primary)", background: "var(--dsw-alias-bg-layer-2)", border: "1px solid var(--dsw-alias-border-l4)", borderRadius: "var(--dsw-radius-md)", outline: "none" },
      // A picker is a button wearing the input's clothes: same box, same type, one
      // state to show (open) and one value to show (the current choice).
      picker: { boxSizing: "border-box", width: "100%", display: "flex", alignItems: "center", gap: "8px", padding: "6px 9px", fontSize: "12px", fontFamily: "var(--dsw-font-family)", color: "var(--dsw-alias-label-primary)", textAlign: "left", background: "var(--dsw-alias-bg-layer-2)", border: "1px solid var(--dsw-alias-border-l4)", borderRadius: "var(--dsw-radius-md)", cursor: "pointer" },
      pickerText: { flex: 1, minWidth: 0, overflow: "hidden", whiteSpace: "nowrap", textOverflow: "ellipsis" },
      pickerOff: { color: "var(--dsw-alias-label-tertiary)", cursor: "default" },
      caret: { flex: "none", fontSize: "9px", color: "var(--dsw-alias-label-tertiary)" },
      // The list opens in place, under the whole pair: this card lives in a
      // scrolling settings panel, where a floating menu is either clipped or
      // covering the field below it.
      panel: { display: "grid", gap: "6px", marginTop: "6px", padding: "8px", border: "1px solid var(--dsw-alias-border-l4)", borderRadius: "var(--dsw-radius-md)", background: "var(--dsw-alias-bg-layer-2)" },
      // A column of rows that each keep their own height. NOT a grid with auto rows:
      // once the list is taller than its maxHeight, a grid resolves every auto track to
      // the item's minimum contribution - and an item with `overflow: hidden` (which the
      // ellipsis needs) contributes zero content height, so all 59 rows collapse to their
      // 10px of padding and the labels read as clipped slivers. Flex rows with flex:none
      // and a definite line-height cannot do that.
      list: { display: "flex", flexDirection: "column", gap: "1px", maxHeight: "220px", overflowY: "auto" },
      option: { boxSizing: "border-box", flex: "none", width: "100%", padding: "5px 8px", fontSize: "12px", lineHeight: "16px", fontFamily: "var(--dsw-font-family)", textAlign: "left", color: "var(--dsw-alias-label-primary)", background: "transparent", border: "none", borderRadius: "4px", cursor: "pointer", overflow: "hidden", whiteSpace: "nowrap", textOverflow: "ellipsis" },
      optionActive: { color: "var(--dsw-alias-label-primary-foreground)", background: "var(--dsw-alias-state-business-primary)" },
      optionOff: { padding: "5px 8px", fontSize: "11px", color: "var(--dsw-alias-label-tertiary)" },
      checkRow: { display: "flex", alignItems: "center", gap: "8px" },
      pair: { display: "grid", gridTemplateColumns: "1fr 1fr", gap: "10px" },
      footer: { display: "flex", alignItems: "center", gap: "10px" },
      btn: { fontSize: "12px", padding: "5px 14px", borderRadius: "var(--dsw-radius-md)", border: "1px solid transparent", cursor: "pointer" },
      primary: { color: "var(--dsw-alias-label-primary-foreground)", background: "var(--dsw-alias-state-business-primary)" },
      ghost: { color: "var(--dsw-alias-label-secondary)", background: "transparent", border: "1px solid var(--dsw-alias-border-l4)" },
      note: { fontSize: "11px", color: "var(--dsw-alias-label-tertiary)" },
      row: { display: "flex", alignItems: "center", gap: "10px" },
      ver: { fontSize: "12px", fontFamily: "var(--dsw-font-family)", color: "var(--dsw-alias-label-secondary)" },
      grow: { flex: 1, minWidth: 0 },
      warn: { fontSize: "11px", color: "var(--dsw-alias-state-warn-primary)" },
      // Which file the kernel row is talking about. Long paths lose their head, not
      // their filename, and the whole one stays in the tooltip.
      pathText: { fontSize: "11px", fontFamily: "var(--dsw-font-family)", color: "var(--dsw-alias-label-tertiary)", whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" },
      err: { fontSize: "11px", color: "var(--dsw-alias-state-error-primary)" },
      ok: { fontSize: "11px", color: "var(--dsw-alias-state-success-primary)" },
      advHead: { display: "flex", alignItems: "center", gap: "6px" },
      advToggle: { display: "inline-flex", alignItems: "center", gap: "6px", padding: 0, background: "transparent", border: "none", cursor: "pointer" },
      advCaret: { fontSize: "10px", color: "var(--dsw-alias-label-tertiary)", width: "10px" },
      advBody: { display: "grid", gap: "10px", marginTop: "10px" },
      // One abnormal check: a card of its own, because each is a separate problem
      // with its own "what you lose / what to do" pair.
      healthItem: { display: "grid", gap: "3px", padding: "8px 10px", border: "1px solid var(--dsw-alias-border-l4)", borderRadius: "var(--dsw-radius-md)", background: "var(--dsw-alias-bg-layer-2)" },
      // The skill blocklist multi-select: chips inside a box that also holds the inline
      // search; the row list reuses the model picker's flex column.
      multiBox: { position: "relative", boxSizing: "border-box", width: "100%", display: "flex", flexWrap: "wrap", alignItems: "center", gap: "5px", padding: "4px 6px", minHeight: "30px", background: "var(--dsw-alias-bg-layer-2)", border: "1px solid var(--dsw-alias-border-l4)", borderRadius: "var(--dsw-radius-md)" },
      // The border is written as three longhands, never the `border` shorthand:
      // React writes inline styles through CSSOM, which expands a shorthand into
      // its longhands, so when the chipSel borderColor override is removed the
      // colour part is emptied and the border falls back to the UA button border
      // colour (white in the dark theme). As longhands the grey token here is
      // put back when the override goes.
      chip: { display: "inline-flex", alignItems: "center", gap: "4px", padding: "1px 6px", fontSize: "11px", color: "var(--dsw-alias-label-primary)", background: "var(--dsw-alias-bg-layer-1)", borderWidth: "1px", borderStyle: "solid", borderColor: "var(--dsw-alias-border-l4)", borderRadius: "4px" },
      // A chip in the live selection: the Host primary token on the border and one
      // layer up for the fill (the row-hover idiom, fallback written into the value).
      chipSel: { borderColor: "var(--dsw-alias-state-business-primary)", background: "var(--dsw-alias-bg-layer-3, var(--dsw-alias-bg-layer-2))" },
      chipX: { padding: 0, margin: 0, fontSize: "12px", lineHeight: 1, color: "var(--dsw-alias-label-tertiary)", background: "transparent", border: "none", cursor: "pointer" },
      // The rubber band: a hairline in the same token, filled by its own opacity.
      band: { position: "absolute", boxSizing: "border-box", pointerEvents: "none", border: "1px solid var(--dsw-alias-state-business-primary)", background: "var(--dsw-alias-state-business-primary)", opacity: 0.18, borderRadius: "2px" },
      // The "3 selected - Backspace deletes..." line under the box while a selection is live.
      skillSelNote: { fontSize: "11px", color: "var(--dsw-alias-state-business-primary)" },
      multiInput: { flex: 1, minWidth: "90px", boxSizing: "border-box", padding: "2px 2px", fontSize: "12px", fontFamily: "var(--dsw-font-family)", color: "var(--dsw-alias-label-primary)", background: "transparent", border: "none", outline: "none" },
      skillRow: { boxSizing: "border-box", flex: "none", width: "100%", display: "flex", alignItems: "baseline", gap: "8px", padding: "5px 8px", fontSize: "12px", fontFamily: "var(--dsw-font-family)", textAlign: "left", color: "var(--dsw-alias-label-primary)", background: "transparent", border: "none", borderRadius: "4px", cursor: "pointer" },
      skillName: { flex: "none", color: "var(--dsw-alias-label-primary)" },
      skillDesc: { flex: 1, minWidth: 0, color: "var(--dsw-alias-label-tertiary)", overflow: "hidden", whiteSpace: "nowrap", textOverflow: "ellipsis" },
      skillTag: { flex: "none", fontSize: "10px", color: "var(--dsw-alias-label-tertiary)" },
      skillTick: { flex: "none", width: "14px", color: "var(--dsw-alias-state-business-primary)" },
    };

    /**
     * Where this Host keeps its model catalog.
     *
     * Two doorplates, one catalog: `remote.models.catalog()` since DSH 0.2.3-alpha.3,
     * `remote.session.modelCatalog()` before it. Read through `ctx.get` so a namespace
     * this build never mounted is *absent* rather than a thrown access error - reading
     * `ctx.remote.x` for an un-injected namespace throws, and that is how a settings
     * card once blanked itself. The two are picked by whether the method exists, not
     * by asking the Host its version: a version check is one more thing that goes stale.
     */
    function catalogSource(ctx) {
      const pick = (name, method) => {
        const service = ctx && typeof ctx.get === "function" ? ctx.get(name) : undefined;
        if (!service || typeof service[method] !== "function") return null;
        return () => service[method]();
      };
      return pick("remote.models", "catalog") || pick("remote.session", "modelCatalog");
    }

    /**
     * The Host's own model catalog: the same list the model menu in the composer
     * reads. Failure is not an error state here - "follow the session" is the
     * default and works without it.
     */
    function useCatalog(ctx) {
      const [state, setState] = React.useState({ status: "loading", groups: [], failures: [] });
      React.useEffect(() => {
        let live = true;
        const read = () => {
          const source = catalogSource(ctx);
          if (!source) return false;
          Promise.resolve(source()).then((result) => {
            if (!live) return;
            const value = result && result.ok ? result.value : undefined;
            setState({
              status: value ? "ready" : "failed",
              groups: value && Array.isArray(value.groups) ? value.groups : [],
              failures: value && Array.isArray(value.failures) ? value.failures : [],
            });
          }, () => {
            if (live) setState({ status: "failed", groups: [], failures: [] });
          });
          return true;
        };
        // A Host mounts its own namespaces as its client assembly starts, so this
        // card can paint before `remote.models` exists. Take it when it arrives
        // rather than writing "no model list" for the rest of the session.
        let follow;
        if (!read() && ctx && typeof ctx.inject === "function") {
          follow = ctx.inject(["remote.models"], () => { read(); });
        }
        return () => {
          live = false;
          if (follow && typeof follow.dispose === "function") follow.dispose();
        };
      }, [ctx]);
      return state;
    }

    /**
     * The Host skill directory for the "never re-inject" picker: every skill the
     * current Host can load (global + the live workspace's project skills), read
     * once through the plugin's own adgcSkills seat. One call, no arguments.
     */
    function useSkillCatalog(skillsRemote) {
      const [state, setState] = React.useState({ status: "loading", skills: [] });
      React.useEffect(() => {
        let live = true;
        const read = () => {
          if (!skillsRemote || typeof skillsRemote.list !== "function") return false;
          if (typeof skillsRemote.get === "function" && !skillsRemote.get()) return false;
          Promise.resolve(skillsRemote.list()).then((value) => {
            if (!live) return;
            if (!value) { setState((prev) => (prev.status === "ready" ? prev : { status: "failed", skills: [] })); return; }
            setState({ status: value.available === false ? "failed" : "ready", skills: Array.isArray(value.skills) ? value.skills : [] });
          }, () => { if (live) setState((prev) => (prev.status === "ready" ? prev : { status: "failed", skills: [] })); });
          return true;
        };
        read();
        const stop = skillsRemote && typeof skillsRemote.subscribe === "function" ? skillsRemote.subscribe(read) : undefined;
        return () => { live = false; if (typeof stop === "function") stop(); };
      }, [skillsRemote]);
      return state;
    }

    /** A stored comma value as an ordered, case-insensitively de-duplicated name list. */
    function splitBlocklistNames(value) {
      const seen = new Set();
      const out = [];
      for (const part of String(value == null ? "" : value).split(",")) {
        const name = part.trim();
        if (!name) continue;
        const key = name.toLowerCase();
        if (seen.has(key)) continue;
        seen.add(key);
        out.push(name);
      }
      return out;
    }

    /** One label for a SkillSummary.source bucket. */
    function skillSourceLabel(source, t) {
      const bucket = String(source || "").toLowerCase();
      if (bucket.indexOf("project") === 0) return t("skillSourceProject");
      if (bucket.indexOf("user") === 0) return t("skillSourceUser");
      if (bucket === "bundled") return t("skillSourceBundled");
      return t("skillSourceOther");
    }

    /**
     * The rows the picker shows: the catalog filtered by the query, selected rows
     * first, plus any stored name the catalog no longer carries (pinned, so a skill
     * that vanished from disk stays visible and removable). Pinned rows never filter.
     */
    function skillBlockRows(skills, selected, query) {
      const chosen = new Set(selected.map((name) => name.toLowerCase()));
      const catalog = Array.isArray(skills) ? skills : [];
      const known = new Set(catalog.map((skill) => String(skill.name).toLowerCase()));
      const pinned = selected
        .filter((name) => !known.has(name.toLowerCase()))
        .map((name) => ({ name, description: "", source: "", selected: true, missing: true }));
      const needle = String(query == null ? "" : query).trim().toLowerCase();
      const rows = catalog.map((skill) => ({
        name: String(skill.name),
        description: String(skill.description || ""),
        source: String(skill.source || ""),
        selected: chosen.has(String(skill.name).toLowerCase()),
        missing: false,
      })).filter((row) => !needle || row.name.toLowerCase().indexOf(needle) >= 0 || row.description.toLowerCase().indexOf(needle) >= 0);
      return pinned.concat(rows.filter((row) => row.selected), rows.filter((row) => !row.selected));
    }

    /**
     * Keep the picker's rows in the order they had when the panel opened. The base
     * rows put selected skills first, which is right for a fresh open; doing it on
     * every click or keystroke, though, reflows the live list under the pointer and
     * a click near the bottom makes it jump back to the top. Freeze the order at
     * open; a row the snapshot does not name (one just added, or one a search
     * surfaced) goes after the named ones, keeping its original relative place.
     */
    function orderBlockRows(rows, order) {
      const list = Array.isArray(rows) ? rows : [];
      if (!Array.isArray(order) || order.length === 0) return list;
      const rank = new Map();
      order.forEach((name, index) => {
        const key = String(name).toLowerCase();
        if (!rank.has(key)) rank.set(key, index);
      });
      return list
        .map((row, index) => {
          const key = String(row.name).toLowerCase();
          return { row, index, rank: rank.has(key) ? rank.get(key) : Infinity };
        })
        .sort((a, b) => (a.rank - b.rank) || (a.index - b.index))
        .map((entry) => entry.row);
    }

    /**
     * What a keypress means in the blocklist picker. Pure, so it is pinned by tests:
     * arrows and Ctrl-n / Ctrl-p (vim) move the highlight, Enter commits the typed
     * text (adds it) or toggles the highlighted row, Escape closes.
     */
    function blocklistKey(event, { listCount, active, hasInput }) {
      if (!event) return null
      const key = event.key
      const ctrl = Boolean(event.ctrlKey)
      // Nothing is highlighted until an arrow (or Ctrl-n / Ctrl-p) picks a row; this
      // keeps the visual and the Enter action agreeing. Navigation wraps at both ends.
      if (key === "Escape") return { kind: "close" }
      if (listCount > 0 && (key === "ArrowDown" || (ctrl && key === "n"))) return { kind: "move", index: active < 0 ? 0 : (active + 1) % listCount }
      if (listCount > 0 && (key === "ArrowUp" || (ctrl && key === "p"))) return { kind: "move", index: active < 0 ? listCount - 1 : (active - 1 + listCount) % listCount }
      if (key === "Enter") {
        if (active >= 0 && active < listCount) return { kind: "toggle", index: active }
        if (hasInput) return { kind: "add" }
        return { kind: "none" }
      }
      return null
    }

    /**
     * Backspace at the very start of an empty box reverts the last added skill back
     * into editable input text (its chip is removed, its name becomes the query).
     * Pure, so the round-trip is pinned by tests. Returns null when it does not apply
     * (there is typed text to delete first, a selection is live, or nothing is added).
     */
    function blocklistBackspace(state) {
      const info = state || {}
      const selected = info.selected
      if (!Array.isArray(selected) || selected.length === 0) return null
      if (info.selectionStart !== 0 || info.selectionEnd !== 0) return null
      if (String(info.query == null ? "" : info.query) !== "") return null
      return { name: selected[selected.length - 1], rest: selected.slice(0, -1) }
    }

    /**
     * Clipboard text to names: commas, whitespace (space, tab, newline) and semicolons
     * all separate; a leading slash is dropped because a chat message names a skill
     * "/bro"; blanks go; duplicates match case-insensitively and the first spelling wins.
     */
    function blocklistImport(text) {
      const seen = new Set();
      const out = [];
      for (const part of String(text == null ? "" : text).split(/[,\s;]+/)) {
        const name = part.trim().replace(/^\/+/, "").trim();
        if (!name) continue;
        const key = name.toLowerCase();
        if (seen.has(key)) continue;
        seen.add(key);
        out.push(name);
      }
      return out;
    }

    /**
     * The selected names as clipboard text: the list's own order, ", " between them.
     * The selection's own order is not the user's order - the list is.
     */
    function blocklistExport(names, sel) {
      const list = Array.isArray(names) ? names : [];
      const chosen = new Set((Array.isArray(sel) ? sel : []).map((name) => String(name).toLowerCase()));
      return list.filter((name) => chosen.has(String(name).toLowerCase())).join(", ");
    }

    /**
     * What a shortcut means in the blocklist box, or null to leave it to the browser.
     * Pure, so the whole key map is pinned without a DOM.
     *
     * While the search box holds text every key is the input box's own (selecting,
     * deleting, pasting, undoing typing, IME composition): all of them answer null.
     * With the box empty the list owns Ctrl/Cmd+A, Ctrl/Cmd+Z, Ctrl/Cmd+Shift+Z or
     * Ctrl/Cmd+Y, Backspace / Delete over a live selection, and Escape to drop that
     * selection. Escape with nothing selected answers null too, so blocklistKey still
     * closes the panel.
     */
    function blocklistShortcut(event, state) {
      if (!event) return null;
      const info = state || {};
      const query = String(info.query == null ? "" : info.query);
      if (query !== "" || event.altKey) return null;
      const key = typeof event.key === "string" ? event.key : "";
      const ctrl = Boolean(event.ctrlKey || event.metaKey);
      const sel = Array.isArray(info.sel) ? info.sel : [];
      if (key === "Escape") return sel.length > 0 ? "clearSelection" : null;
      const lower = key.toLowerCase();
      if (ctrl && lower === "a" && !event.shiftKey) return "selectAll";
      if (ctrl && lower === "z") return event.shiftKey ? "redo" : "undo";
      if (ctrl && lower === "y") return "redo";
      if (key === "Backspace" || key === "Delete") return sel.length > 0 ? "deleteSelection" : null;
      return null;
    }

    /**
     * Which chips a rubber band touches: a chip and a band intersect unless one is
     * wholly on one side of the other, so a touch along an edge counts too (the
     * pointer reaching the chip's first row picks it up). Chip order, blanks dropped.
     */
    function blocklistBandHits(chips, band) {
      const list = Array.isArray(chips) ? chips : [];
      if (!band || typeof band !== "object") return [];
      const left = Math.min(band.left, band.right);
      const right = Math.max(band.left, band.right);
      const top = Math.min(band.top, band.bottom);
      const bottom = Math.max(band.top, band.bottom);
      const hits = [];
      for (const chip of list) {
        if (!chip || typeof chip.name !== "string" || chip.name === "") continue;
        const cLeft = Math.min(chip.left, chip.right);
        const cRight = Math.max(chip.left, chip.right);
        const cTop = Math.min(chip.top, chip.bottom);
        const cBottom = Math.max(chip.top, chip.bottom);
        if (cRight < left || cLeft > right || cBottom < top || cTop > bottom) continue;
        hits.push(chip.name);
      }
      return hits;
    }

    /** How many list snapshots each way the blocklist remembers. */
    const BLOCKLIST_UNDO_MAX = 50;

    /** The names that still exist in the list, in the list's own order and spelling. */
    function blocklistPick(names, sel) {
      const keys = new Set((Array.isArray(sel) ? sel : []).map((name) => String(name).toLowerCase()));
      if (keys.size === 0) return [];
      return names.filter((name) => keys.has(name.toLowerCase()));
    }

    /** Push one snapshot, dropping the oldest past the cap. */
    function blocklistPush(stack, snapshot) {
      const next = stack.concat([snapshot]);
      return next.length > BLOCKLIST_UNDO_MAX ? next.slice(next.length - BLOCKLIST_UNDO_MAX) : next;
    }

    /** Two name lists are the same list - the only question a no-op change answers. */
    function blocklistSameNames(a, b) {
      return a.length === b.length && a.every((name, index) => name === b[index]);
    }

    /** Trim, drop blanks, de-duplicate case-insensitively (first spelling wins). */
    function blocklistDedupe(list) {
      const seen = new Set();
      const out = [];
      for (const raw of Array.isArray(list) ? list : []) {
        const name = String(raw == null ? "" : raw).trim();
        if (!name) continue;
        const key = name.toLowerCase();
        if (seen.has(key)) continue;
        seen.add(key);
        out.push(name);
      }
      return out;
    }

    /**
     * The whole edit model of the blocklist as one pure reducer:
     *   { names, sel, undo, redo } -> { names, sel, undo, redo }
     *
     * names is the list the field is showing (the form still owns the value), sel the
     * live selection, undo / redo are name snapshots - never selection snapshots: undo
     * restores the list and drops the selection. Only a change to the list pushes a
     * step: removing a name that is not there, adding only duplicates or pasting
     * nothing is not a step. Actions:
     *   { type: "add", names: string[] }
     *   { type: "remove", names: string[] }
     *   { type: "deleteSelection" }
     *   { type: "paste", names: string[] }   replaces the selection, else appends
     *   { type: "select", names: string[] }  the band: unions into the selection
     *   { type: "selectAll" }
     *   { type: "toggleSelect", name: string }
     *   { type: "clearSelect" }
     *   { type: "undo" }
     *   { type: "redo" }
     */
    function blocklistApply(state, action) {
      const cur = state && typeof state === "object" ? state : {};
      const names = Array.isArray(cur.names) ? cur.names.map(String) : [];
      const undo = Array.isArray(cur.undo) ? cur.undo : [];
      const redo = Array.isArray(cur.redo) ? cur.redo : [];
      const sel = blocklistPick(names, cur.sel);
      const act = action && typeof action === "object" ? action : {};
      const listed = Array.isArray(act.names) ? act.names : [];
      const keep = (nextSel) => ({ names, sel: blocklistPick(names, nextSel), undo, redo });
      const record = (nextNames, nextSel) => ({
        names: nextNames,
        sel: blocklistPick(nextNames, nextSel),
        undo: blocklistPush(undo, names.slice()),
        redo: [],
      });
      if (act.type === "select") return keep(sel.concat(listed));
      if (act.type === "selectAll") return keep(names);
      if (act.type === "toggleSelect") {
        const key = String(act.name == null ? "" : act.name).toLowerCase();
        if (!key) return keep(sel);
        const on = sel.some((name) => name.toLowerCase() === key);
        return keep(on ? sel.filter((name) => name.toLowerCase() !== key) : sel.concat([String(act.name)]));
      }
      if (act.type === "clearSelect") return keep([]);
      if (act.type === "add") {
        const seen = new Set(names.map((name) => name.toLowerCase()));
        const next = names.slice();
        for (const name of blocklistDedupe(listed)) {
          const key = name.toLowerCase();
          if (seen.has(key)) continue;
          seen.add(key);
          next.push(name);
        }
        if (blocklistSameNames(next, names)) return keep(sel);
        return record(next, sel);
      }
      if (act.type === "remove") {
        const drop = new Set(listed.map((name) => String(name).toLowerCase()));
        const next = names.filter((name) => !drop.has(name.toLowerCase()));
        if (blocklistSameNames(next, names)) return keep(sel);
        return record(next, sel);
      }
      if (act.type === "deleteSelection") {
        if (sel.length === 0) return keep(sel);
        const drop = new Set(sel.map((name) => name.toLowerCase()));
        const next = names.filter((name) => !drop.has(name.toLowerCase()));
        if (blocklistSameNames(next, names)) return keep([]);
        return record(next, []);
      }
      if (act.type === "paste") {
        const incoming = blocklistDedupe(listed);
        if (incoming.length === 0) return keep(sel);
        const drop = new Set(sel.map((name) => name.toLowerCase()));
        const base = sel.length > 0 ? names.filter((name) => !drop.has(name.toLowerCase())) : names.slice();
        const seen = new Set(base.map((name) => name.toLowerCase()));
        const next = base.slice();
        for (const name of incoming) {
          const key = name.toLowerCase();
          if (seen.has(key)) continue;
          seen.add(key);
          next.push(name);
        }
        if (blocklistSameNames(next, names)) return keep(sel);
        return record(next, []);
      }
      if (act.type === "undo" || act.type === "redo") {
        const from = act.type === "undo" ? undo : redo;
        if (from.length === 0) return keep(sel);
        const snapshot = from[from.length - 1];
        const rest = from.slice(0, -1);
        const nextNames = Array.isArray(snapshot) ? snapshot.map(String) : [];
        const moved = blocklistPush(act.type === "undo" ? redo : undo, names.slice());
        return {
          names: nextNames,
          sel: [],
          undo: act.type === "undo" ? rest : moved,
          redo: act.type === "undo" ? moved : rest,
        };
      }
      return keep(sel);
    }

    /**
     * The skill blocklist as a chip-and-search multi-select (prototype variant A).
     * Selected names are chips in the box; the list opens in place under it, filtered
     * as you type, selected rows first. A typed name not in the catalog can still be
     * added, so a project or preset skill the directory cannot see is one keypress away.
     *
     * The component is only "DOM event -> blocklistApply action" and paint: every rule
     * (multi-select, clipboard, undo) lives in the pure helpers above.
     */
    function SkillBlocklistField(props) {
      const { t, field, value, disabled, onEdit, skillCatalog } = props;
      const selected = splitBlocklistNames(value);
      const [open, setOpen] = React.useState(false);
      const [query, setQuery] = React.useState("");
      const [active, setActive] = React.useState(-1);
      const [order, setOrder] = React.useState(null);
      const [editor, setEditor] = React.useState(() => ({ sel: [], undo: [], redo: [] }));
      const [band, setBand] = React.useState(null);
      const search = React.useRef(null);
      const boxRef = React.useRef(null);
      const drag = React.useRef(null);
      const swallow = React.useRef(false);
      const live = React.useRef(null);
      // A hook read out of its render pass (the test harness walks components) can hand
      // back a slot that belongs to a different component; keep the reads type-safe.
      const queryText = typeof query === "string" ? query : "";
      const store = editor && typeof editor === "object" ? editor : {};
      const storedSel = Array.isArray(store.sel) ? store.sel : [];
      const storedUndo = Array.isArray(store.undo) ? store.undo : [];
      const storedRedo = Array.isArray(store.redo) ? store.redo : [];
      const opened = open === true;
      const fieldKey = (field && field.key) || "reinjectSkillsBlocklist";
      const status = skillCatalog ? skillCatalog.status : "loading";
      const skills = status === "ready" && skillCatalog && Array.isArray(skillCatalog.skills) ? skillCatalog.skills : [];
      // The selection is stored beside the list and shown only through it: a name the
      // list no longer carries drops out here as well as in the reducer.
      const selKeys = new Set(storedSel.map((name) => String(name).toLowerCase()));
      const picked = selected.filter((name) => selKeys.has(name.toLowerCase()));
      const bandRect = band && typeof band === "object" ? band : null;
      live.current = { names: selected, sel: picked, undo: storedUndo, redo: storedRedo, query: queryText };
      const baseRows = status === "ready" ? skillBlockRows(skills, selected, queryText) : [];
      const rows = status === "ready" ? (opened ? orderBlockRows(baseRows, order) : baseRows) : [];
      // Freeze the display order when the panel opens; ordering it on every render
      // would reflow the live list under the cursor (a click near the bottom snaps
      // back to the top). Rows the snapshot never named go after the known ones.
      const openPanel = () => {
        if (!opened) setOrder(skillBlockRows(skills, selected, "").map((row) => row.name.toLowerCase()));
        setOpen(true);
      };
      const snapshot = () => live.current || { names: selected, sel: picked, undo: storedUndo, redo: storedRedo, query: queryText };
      const updateQuery = (next) => {
        setQuery(next);
        if (live.current) live.current = Object.assign({}, live.current, { query: next });
      };
      /** One transition: the reducer decides, and only a moved list reaches the form. */
      const applyEdit = (action) => {
        const cur = snapshot();
        const next = blocklistApply(cur, action);
        const moved = !blocklistSameNames(cur.names, next.names);
        live.current = Object.assign({}, cur, { names: next.names, sel: next.sel, undo: next.undo, redo: next.redo });
        if (moved) onEdit(fieldKey, next.names.join(", "));
        setEditor({ sel: next.sel, undo: next.undo, redo: next.redo });
        return next;
      };
      /** Keep the keyboard in this box after an edit, or the next shortcut is lost. */
      const focusBox = (nextQuery) => {
        const cur = snapshot();
        const q = typeof nextQuery === "string" ? nextQuery : String(cur.query == null ? "" : cur.query);
        Promise.resolve().then(() => {
          if (q !== "") {
            const input = search.current;
            if (input && typeof input.focus === "function") {
              input.focus();
              if (typeof input.setSelectionRange === "function") input.setSelectionRange(q.length, q.length);
            }
            return;
          }
          const box = boxRef.current;
          if (box && typeof box.focus === "function") box.focus();
        });
      };
      const isOn = (name, list) => (Array.isArray(list) ? list : selected).some((item) => item.toLowerCase() === String(name).toLowerCase());
      const toggleRow = (name) => {
        applyEdit(isOn(name) ? { type: "remove", names: [String(name)] } : { type: "add", names: [String(name)] });
      };
      const isSelfTarget = (event) => {
        const target = event && event.target;
        if (!target) return false;
        const box = boxRef.current;
        if (box && target === box) return true;
        return Boolean(event.currentTarget && target === event.currentTarget);
      };
      const isInputTarget = (target) => {
        if (!target) return false;
        if (search.current && target === search.current) return true;
        return String(target.tagName || target.nodeName || "").toUpperCase() === "INPUT";
      };
      const swallowClick = () => {
        swallow.current = true;
        if (typeof setTimeout === "function") setTimeout(() => { swallow.current = false; }, 0);
      };
      /** The chip rectangles the band test wants; empty without a DOM. */
      const readChips = (node) => {
        const box = node || boxRef.current;
        if (!box || typeof box.querySelectorAll !== "function") return [];
        return Array.prototype.map.call(box.querySelectorAll("[data-skill-chip]"), (node) => {
          if (typeof node.getBoundingClientRect !== "function") return null;
          const rect = node.getBoundingClientRect();
          return { name: node.getAttribute("data-skill-chip") || "", left: rect.left, top: rect.top, right: rect.right, bottom: rect.bottom };
        }).filter((chip) => chip && chip.name !== "");
      };
      // A drag cut short by an unmount still has to release its pointer listeners.
      React.useEffect(() => () => {
        const active = drag.current;
        drag.current = null;
        if (active && typeof active.detach === "function") active.detach();
      }, []);

      const onBoxMouseDown = (event) => {
        if (disabled || !event) return;
        // An empty search box is blank as well: a press there starts a band like a
        // press on the box itself, as long as it holds no text (text keeps native
        // selection). Chips keep their own rule.
        const cur = snapshot();
        const emptyQuery = String(cur.query == null ? "" : cur.query) === "";
        const onSearch = emptyQuery && isInputTarget(event.target);
        if (!isSelfTarget(event) && !onSearch) return;
        if (typeof event.button === "number" && event.button !== 0) return;
        if (event.preventDefault) event.preventDefault();
        swallow.current = false;
        const start = { x: event.clientX, y: event.clientY };
        const state = { moved: false, onSearch, box: boxRef.current, detach: () => {} };
        const onMove = (moveEvent) => {
          if (!moveEvent || typeof moveEvent.clientX !== "number" || typeof moveEvent.clientY !== "number") return;
          if (!state.moved) {
            const dx = Math.abs(moveEvent.clientX - start.x);
            const dy = Math.abs(moveEvent.clientY - start.y);
            if (dx <= CLICK_SLOP_PX && dy <= CLICK_SLOP_PX) return;
            state.moved = true;
            applyEdit({ type: "clearSelect" });
          }
          const rect = {
            left: Math.min(start.x, moveEvent.clientX),
            right: Math.max(start.x, moveEvent.clientX),
            top: Math.min(start.y, moveEvent.clientY),
            bottom: Math.max(start.y, moveEvent.clientY),
          };
          // The band is anchored to the box the press started on, so its origin and
          // the chips it reads come from one element.
          const box = state.box || boxRef.current;
          const origin = box && typeof box.getBoundingClientRect === "function" ? box.getBoundingClientRect() : { left: 0, top: 0 };
          setBand({ left: rect.left - origin.left, top: rect.top - origin.top, width: rect.right - rect.left, height: rect.bottom - rect.top });
          const hits = blocklistBandHits(readChips(box), rect);
          if (hits.length > 0) applyEdit({ type: "select", names: hits });
        };
        const onUp = () => {
          const moved = state.moved;
          state.detach();
          drag.current = null;
          setBand(null);
          if (moved) swallowClick();
          // A plain press on the search box is still a click on it: preventDefault
          // kept the browser from focusing it on mousedown, so hand the focus back
          // here (its onFocus opens the panel) and typing keeps working.
          if (!moved && state.onSearch) {
            const input = search.current;
            if (input && typeof input.focus === "function") input.focus();
            return;
          }
          focusBox();
        };
        const host = typeof window !== "undefined" && typeof window.addEventListener === "function" ? window
          : (typeof document !== "undefined" && typeof document.addEventListener === "function" ? document : null);
        if (host) {
          host.addEventListener("mousemove", onMove);
          host.addEventListener("mouseup", onUp);
          state.detach = () => {
            host.removeEventListener("mousemove", onMove);
            host.removeEventListener("mouseup", onUp);
          };
        }
        drag.current = state;
      };

      const onBoxClick = (event) => {
        if (disabled) return;
        if (swallow.current) { swallow.current = false; return; }
        if (isSelfTarget(event)) {
          applyEdit({ type: "clearSelect" });
          focusBox();
        }
        openPanel();
      };

      const onBoxCopy = (event) => {
        if (!event) return;
        const target = event.target || {};
        const selecting = isInputTarget(target) && typeof target.selectionStart === "number" && typeof target.selectionEnd === "number" && target.selectionStart !== target.selectionEnd;
        if (selecting) return;
        const cur = snapshot();
        if (!Array.isArray(cur.sel) || cur.sel.length === 0) return;
        const data = event.clipboardData || (typeof window !== "undefined" && window.clipboardData) || null;
        if (!data || typeof data.setData !== "function") return;
        if (event.preventDefault) event.preventDefault();
        data.setData("text/plain", blocklistExport(cur.names, cur.sel));
      };

      const onBoxPaste = (event) => {
        if (disabled || !event) return;
        const target = event.target || {};
        const selecting = isInputTarget(target) && typeof target.selectionStart === "number" && typeof target.selectionEnd === "number" && target.selectionStart !== target.selectionEnd;
        const cur = snapshot();
        if (String(cur.query == null ? "" : cur.query) !== "" || selecting) return;
        const data = event.clipboardData || (typeof window !== "undefined" && window.clipboardData) || null;
        if (!data || typeof data.getData !== "function") return;
        const incoming = blocklistImport(data.getData("text/plain"));
        if (incoming.length === 0) return;
        if (event.preventDefault) event.preventDefault();
        applyEdit({ type: "paste", names: incoming });
        focusBox();
      };

      const onBoxBlur = (event) => {
        if (disabled) return;
        const next = event && event.relatedTarget;
        const box = boxRef.current;
        if (box && next && typeof box.contains === "function" && box.contains(next)) return;
        const cur = snapshot();
        if (!Array.isArray(cur.sel) || cur.sel.length === 0) return;
        applyEdit({ type: "clearSelect" });
      };

      const onBoxKeyDown = (event) => {
        if (disabled || !event) return;
        // Composition keys belong to the IME, never to the list.
        if (event.isComposing === true || event.keyCode === 229) return;
        const target = event.target || {};
        const inInput = isInputTarget(target);
        const cur = snapshot();
        const shortcut = blocklistShortcut(event, { query: cur.query, sel: cur.sel });
        if (shortcut) {
          if (event.preventDefault) event.preventDefault();
          if (shortcut === "selectAll") applyEdit({ type: "selectAll" });
          else if (shortcut === "deleteSelection") applyEdit({ type: "deleteSelection" });
          else if (shortcut === "undo") applyEdit({ type: "undo" });
          else if (shortcut === "redo") applyEdit({ type: "redo" });
          else if (shortcut === "clearSelection") applyEdit({ type: "clearSelect" });
          focusBox();
          return;
        }
        const text = String(cur.query == null ? "" : cur.query);
        // A printable character typed with the box itself focused belongs in the
        // search box: focus it and carry the character along.
        if (!inInput && typeof event.key === "string" && event.key.length === 1 && !event.ctrlKey && !event.metaKey && !event.altKey) {
          if (event.preventDefault) event.preventDefault();
          const nextQuery = text + event.key;
          updateQuery(nextQuery);
          openPanel();
          setActive(-1);
          focusBox(nextQuery);
          return;
        }
        if (event.key === "Backspace") {
          const reverted = blocklistBackspace({ selectionStart: target.selectionStart, selectionEnd: target.selectionEnd, query: text, selected: cur.names });
          if (reverted) {
            if (event.preventDefault) event.preventDefault();
            applyEdit({ type: "remove", names: [reverted.name] });
            updateQuery(reverted.name);
            openPanel();
            setActive(-1);
            focusBox(reverted.name);
            return;
          }
        }
        const intent = blocklistKey(event, { listCount: rows.length, active, hasInput: text.trim() !== "" });
        if (!intent) return;
        if (event.preventDefault) event.preventDefault();
        if (intent.kind === "close") {
          // A live selection owns this Escape: it goes, the panel stays. The next
          // Escape has nothing selected and is blocklistKey's close as before.
          if (Array.isArray(cur.sel) && cur.sel.length > 0) {
            applyEdit({ type: "clearSelect" });
            focusBox();
            return;
          }
          setOpen(false);
          updateQuery("");
          setActive(-1);
          return;
        }
        if (intent.kind === "move") { setActive(intent.index); return; }
        if (intent.kind === "add") {
          const typed = text.trim();
          if (typed && !isOn(typed, cur.names)) applyEdit({ type: "add", names: [typed] });
          updateQuery("");
          setActive(-1);
          focusBox("");
          return;
        }
        if (intent.kind === "toggle") { const row = rows[intent.index]; if (row) toggleRow(row.name); }
      };

      const trimmed = queryText.trim();
      const knownExact = skills.some((skill) => String(skill.name).toLowerCase() === trimmed.toLowerCase());
      const canAdd = trimmed && !isOn(trimmed) && !knownExact;
      const missingCount = selected.filter((name) => !skills.some((skill) => String(skill.name).toLowerCase() === name.toLowerCase())).length;
      const total = status === "ready" ? skills.length + missingCount : selected.length;
      const note = status === "loading" ? t("skillBlockLoading") : status === "failed" ? t("skillBlockUnavailable") : "";
      const chips = selected.map((name) => {
        const on = picked.some((item) => item.toLowerCase() === name.toLowerCase());
        const chipStyle = Object.assign({}, s.chip, on ? s.chipSel : {}, { cursor: disabled ? "default" : "pointer", fontFamily: "var(--dsw-font-family)" });
        return h("button", {
          key: name,
          type: "button",
          style: chipStyle,
          disabled,
          "data-skill-chip": name,
          "data-selected": on ? "true" : "false",
          "aria-label": t("skillBlockRemove") + " " + name,
          onClick: (event) => {
            if (event && event.stopPropagation) event.stopPropagation();
            if (disabled) return;
            if (event && (event.ctrlKey || event.metaKey)) {
              applyEdit({ type: "toggleSelect", name });
              focusBox();
              return;
            }
            applyEdit({ type: "remove", names: [name] });
            focusBox();
          },
        }, name, h("span", { style: s.chipX, "aria-hidden": "true" }, "\u00d7"));
      });
      const emptyText = trimmed ? t("skillBlockEmpty") : t("skillBlockNone");
      const panel = !opened ? null : h("div", { style: s.panel },
        h("div", { style: s.list },
          status === "ready" && rows.length === 0 && !canAdd ? h("div", { style: s.optionOff }, emptyText) : null,
          rows.map((row, index) => h("button", {
            key: row.name,
            type: "button",
            disabled,
            style: Object.assign({}, s.skillRow, row.selected ? { background: "var(--dsw-alias-bg-layer-1)" } : {}, index === active ? { background: "var(--dsw-alias-bg-layer-1)", boxShadow: "inset 2px 0 0 var(--dsw-alias-state-business-primary)" } : {}),
            onClick: () => { toggleRow(row.name); focusBox(); },
            onMouseEnter: () => setActive(index),
          },
            h("span", { style: s.skillTick }, row.selected ? "\u2713" : ""),
            h("span", { style: s.skillName }, row.name),
            h("span", { style: s.skillDesc }, row.missing ? t("skillBlockMissing") : row.description),
            row.missing ? null : h("span", { style: s.skillTag }, skillSourceLabel(row.source, t)))),
          canAdd ? h("button", { key: "__add", type: "button", disabled, style: s.skillRow, onClick: () => { applyEdit({ type: "add", names: [trimmed] }); updateQuery(""); focusBox(""); } },
            h("span", { style: s.skillTick }, "+"),
            h("span", { style: s.skillName }, t("skillBlockAdd").replace("{name}", trimmed))) : null),
        h("div", { style: Object.assign({}, s.note, { display: "flex", justifyContent: "space-between", alignItems: "center" }) },
          h("span", {}, t("skillBlockCount").replace("{n}", String(selected.length)).replace("{m}", String(total))),
          h("button", { type: "button", style: { padding: 0, background: "transparent", border: "none", color: "var(--dsw-alias-label-tertiary)", cursor: "pointer", font: "inherit" }, onClick: () => { setOpen(false); focusBox(); } }, t("skillBlockClose"))));
      return h("div", { style: s.field },
        h(LabelRow, { text: t(fieldKey), hint: t(fieldKey + "Hint") }),
        h("div", {
          ref: boxRef,
          // A disabled field takes no keyboard: no Tab stop, no shortcuts.
          tabIndex: disabled ? -1 : 0,
          style: disabled ? Object.assign({}, s.multiBox, s.pickerOff) : s.multiBox,
          onMouseDown: onBoxMouseDown,
          onClick: onBoxClick,
          onKeyDown: onBoxKeyDown,
          onCopy: onBoxCopy,
          onPaste: onBoxPaste,
          onBlur: onBoxBlur,
        },
          chips,
          h("input", {
            ref: search,
            id: NS + "-" + fieldKey,
            type: "search",
            value: queryText,
            disabled,
            spellCheck: false,
            autoComplete: "off",
            style: s.multiInput,
            placeholder: selected.length === 0 ? t("skillBlockSearch") : "",
            "aria-label": t("skillBlockSearch"),
            onFocus: () => { openPanel(); setActive(-1); },
            onChange: (event) => { updateQuery(event.target.value); openPanel(); setActive(-1); },
          }),
          bandRect ? h("div", { "data-skill-band": "true", "aria-hidden": "true", style: Object.assign({}, s.band, bandRect) }) : null),
        picked.length > 0 ? h("div", { style: s.skillSelNote, "data-skill-status": "true" }, t("skillBlockSelected").replace("{n}", String(picked.length))) : null,
        note ? h("div", { style: s.note }, note) : null,
        panel);
    }

    /** The "?" that carries a field's explanation: on hover, on focus, or on tap. */
    function Hint(props) {
      const [open, setOpen] = React.useState(false);
      return h("span", { style: s.hintWrap },
        h("button", {
          type: "button",
          style: s.hintButton,
          "aria-label": props.text,
          onMouseEnter: () => setOpen(true),
          onMouseLeave: () => setOpen(false),
          onFocus: () => setOpen(true),
          onBlur: () => setOpen(false),
          onClick: () => setOpen((was) => !was),
        }, props.symbol || "?"),
        open ? h("span", { role: "tooltip", style: s.bubble }, props.text) : null);
    }

    function LabelRow(props) {
      return h("div", { style: s.labelRow },
        h("label", { htmlFor: props.htmlFor, style: s.label }, props.text),
        props.hint ? h(Hint, { text: props.hint }) : null);
    }

    function Select(props) {
      return h("select", {
        id: props.id,
        value: props.value,
        disabled: props.disabled,
        style: s.input,
        onChange: props.onChange,
      }, props.options.map((option) => h("option", { key: option.value, value: option.value }, option.label)));
    }

    /**
     * The model menu, honest about a value the provider no longer offers.
     *
     * A summary model kept in settings can outlive the catalog entry it named (a
     * renamed or removed id). A React controlled <select> whose value matches no
     * option picks the first one in the list instead, so the dead id masquerades
     * as the catalog's first entry - which is how a setting that read "永不卡住"
     * (group/never-stuck) once ran a fold on a model that had been pulled. Keep
     * the current id as an explicit, flagged option so the real value is on
     * screen (one pick fixes it), rather than dressed up as the first model.
     */
    function modelOptions(models, current, missingLabel, followLabel) {
      if (models.length === 0) return [{ value: current, label: current || followLabel }];
      if (!current || models.some((entry) => entry.value === current)) return models;
      return [{ value: current, label: current + " " + missingLabel, pinned: true }].concat(models);
    }

    /**
     * The rows a filter may hide. A pinned row answers a question no query can -
     * "where is the value I stored", "how do I get back to the default" - so no
     * filter takes it away. Matching is a case-insensitive substring over the id
     * and the label, in catalog order: in a settings form, predictable beats
     * clever, and nobody has to be told why one row came first.
     */
    function filterRows(rows, query) {
      const needle = String(query == null ? "" : query).trim().toLowerCase();
      if (!needle) return rows;
      return rows.filter((row) => row.pinned
        || String(row.value).toLowerCase().indexOf(needle) >= 0
        || String(row.label).toLowerCase().indexOf(needle) >= 0);
    }

    /**
     * The summary model, as two pickers over the Host catalog: provider, then that
     * provider's models.
     *
     * Not native <select>s: a select's option list cannot be filtered while it is
     * open, so "type to narrow" has nowhere to live there, and a catalog of a few
     * hundred models is what a native list is worst at. The list opens in place,
     * under the pair, instead of floating - this card sits in a scrolling settings
     * panel, where an overlay is either clipped or covering the field below.
     *
     * Two rows survive every query: the follow-the-session default (the only way
     * back to it) and whatever value is stored, so a provider or model the catalog
     * has since renamed or dropped stays visible with a row to click. What the
     * picker never does is let a dead id pose as another entry: the trigger shows
     * exactly what is stored, and only a pick changes it.
     */
    function ModelField(props) {
      const { t, field, value, disabled, onEdit, catalog } = props;
      const text = String(value || "");
      const slash = text.indexOf("/");
      const provider = slash > 0 ? text.slice(0, slash) : "";
      const modelId = slash > 0 ? text.slice(slash + 1) : "";
      const groups = catalog ? catalog.groups : [];
      const chosen = groups.filter((group) => group.id === provider)[0];
      const models = chosen ? chosen.models.map((entry) => ({ value: entry.id, label: entry.name || entry.id })) : [];
      const chosenModel = models.filter((entry) => entry.value === modelId)[0];
      const providers = [{ value: "", label: t("followSession"), pinned: true }]
        .concat(provider && !chosen ? [{ value: provider, label: provider + " " + t("providerMissing"), pinned: true }] : [])
        .concat(groups.map((group) => ({ value: group.id, label: group.name || group.id })));
      const [open, setOpen] = React.useState(null);
      const [query, setQuery] = React.useState("");
      const [active, setActive] = React.useState(0);
      const search = React.useRef(null);
      const list = React.useRef(null);
      const panelId = NS + "-model-picker";
      const rowsFor = (which) => (which === "provider" ? providers : modelOptions(models, modelId, t("modelMissing"), t("followSession")));
      const currentOf = (which) => (which === "provider" ? provider : modelId);
      const rows = open ? filterRows(rowsFor(open), query) : [];
      const at = (index) => Math.max(0, Math.min(index, rows.length - 1));
      // A query narrows the list to matches, so the caret starts on the first real
      // one: on a pinned row (the default, or a value the catalog dropped) Enter
      // would answer a question nobody asked.
      const firstMatch = (list) => {
        const index = list.map((row) => (row.pinned ? 1 : 0)).indexOf(0);
        return index < 0 ? 0 : index;
      };
      const show = (which) => {
        const next = open === which ? null : which;
        setOpen(next);
        setQuery("");
        if (!next) return;
        const found = rowsFor(next).map((row) => row.value).indexOf(currentOf(next));
        setActive(found < 0 ? 0 : found);
      };
      const pick = (which, next) => {
        setOpen(null);
        setQuery("");
        if (!which) return;
        if (which === "provider") {
          // Picking the provider already set is not a request to change its model.
          if (next === provider) return;
          const hit = groups.filter((group) => group.id === next)[0];
          const first = hit && hit.models.length > 0 ? hit.models[0].id : "";
          onEdit(field.key, next && first ? next + "/" + first : "");
          return;
        }
        if (next !== modelId) onEdit(field.key, provider && next ? provider + "/" + next : "");
      };
      const onKeyDown = (event) => {
        const key = event && event.key;
        const stop = () => { if (event && typeof event.preventDefault === "function") event.preventDefault(); };
        if (key === "Escape") { stop(); show(open); return; }
        if (key === "ArrowDown") { stop(); setActive((index) => at(index + 1)); return; }
        if (key === "ArrowUp") { stop(); setActive((index) => at(index - 1)); return; }
        if (key !== "Enter") return;
        stop();
        const row = rows[at(active)];
        if (row) pick(open, row.value);
      };
      // Opening takes the caret and puts the stored row in view: with a few hundred
      // models, a list that starts at the top hides the one row the user came to see.
      React.useEffect(() => {
        if (!open) return;
        const input = search.current;
        if (input && typeof input.focus === "function") input.focus();
        const box = list.current;
        const selected = box && typeof box.querySelector === "function" ? box.querySelector('[aria-selected="true"]') : null;
        if (selected && typeof selected.scrollIntoView === "function") selected.scrollIntoView({ block: "nearest" });
      }, [open]);
      const trigger = (which, id, shown, off) => h("button", {
        type: "button",
        id,
        disabled: off,
        style: off ? Object.assign({}, s.picker, s.pickerOff) : s.picker,
        "aria-haspopup": "listbox",
        "aria-expanded": open === which,
        "aria-controls": open === which ? panelId : undefined,
        onClick: () => show(which),
      }, h("span", { style: s.pickerText }, shown), h("span", { style: s.caret, "aria-hidden": true }, open === which ? "\u25B4" : "\u25BE"));
      const note = catalog && catalog.status === "loading" ? t("catalogLoading") : (catalog && catalog.status === "failed" ? t("catalogFailed") : "");
      const failures = catalog && catalog.failures ? catalog.failures : [];
      const what = () => t("filterBox").replace("{what}", t(open === "provider" ? "summaryProvider" : "summaryModelId"));
      const panel = !open ? null : h("div", { id: panelId, style: s.panel },
        h("input", {
          ref: search,
          type: "search",
          value: query,
          spellCheck: false,
          autoComplete: "off",
          style: s.input,
          "aria-label": what(),
          placeholder: what(),
          onChange: (event) => { setQuery(event.target.value); setActive(firstMatch(filterRows(rowsFor(open), event.target.value))); },
          onKeyDown,
        }),
        h("div", { ref: list, role: "listbox", "aria-label": what(), style: s.list },
          rows.map((row, index) => h("button", {
            key: open + "|" + row.value,
            type: "button",
            role: "option",
            "aria-selected": row.value === currentOf(open),
            style: index === active ? Object.assign({}, s.option, s.optionActive) : s.option,
            onMouseEnter: () => setActive(index),
            onClick: () => pick(open, row.value),
          }, row.label))),
        // The pinned rows are still there, so "nothing matched" cannot be read off
        // an empty list: say it, or a query that hit nothing looks like a query
        // that hit the default.
        query.trim() !== "" && rows.every((row) => row.pinned) ? h("div", { style: s.optionOff }, t("noMatch")) : null);
      return h("div", { style: s.field },
        h(LabelRow, { text: t(field.key), hint: t(field.key + "Hint") }),
        h("div", { style: s.pair },
          h("div", { style: s.field },
            h("label", { htmlFor: NS + "-provider", style: s.subLabel }, t("summaryProvider")),
            trigger("provider", NS + "-provider", chosen ? (chosen.name || chosen.id) : (provider || t("followSession")), disabled)),
          h("div", { style: s.field },
            h("label", { htmlFor: NS + "-model", style: s.subLabel }, t("summaryModelId")),
            trigger("model", NS + "-model", chosenModel ? chosenModel.label : (modelId || t("followSession")), disabled || !provider))),
        panel,
        note ? h("div", { style: s.note }, note) : null,
        failures.length === 0 ? null : h("div", {
          style: s.note,
          title: failures.map((failure) => failure.id + ": " + (failure.message || "")).join("\n"),
        }, t("providersFailed").replace("{list}", failures.map((failure) => failure.name || failure.id).join(t("listSep")))));
    }

    function EffortField(props) {
      const { t, field, value, disabled, onEdit } = props;
      const options = [{ value: "", label: t("followSession") }].concat(EFFORTS.map((name) => ({ value: name, label: name })));
      return h("div", { style: s.field },
        h(LabelRow, { htmlFor: NS + "-" + field.key, text: t(field.key), hint: t(field.key + "Hint") }),
        h(Select, { id: NS + "-" + field.key, value: String(value || ""), disabled, options, onChange: (e) => onEdit(field.key, e.target.value) }));
    }

    function ChoiceField(props) {
      const { t, field, value, disabled, onEdit } = props;
      const options = (field.options || []).map((name) => ({ value: name, label: t(field.key + "_" + name) }));
      return h("div", { style: s.field },
        h(LabelRow, { htmlFor: NS + "-" + field.key, text: t(field.key), hint: t(field.key + "Hint") }),
        h(Select, { id: NS + "-" + field.key, value: String(value || ""), disabled, options, onChange: (e) => onEdit(field.key, e.target.value) }));
    }

    function Field(props) {
      const { t, field, snap, value, disabled, onEdit } = props;
      const label = t(field.key);
      const hint = t(field.key + "Hint");
      if (field.key === "reinjectSkillsBlocklist") return h(SkillBlocklistField, Object.assign({}, props));
      if (field.kind === "model") return h(ModelField, Object.assign({}, props));
      if (field.kind === "effort") return h(EffortField, Object.assign({}, props));
      if (field.kind === "choice") return h(ChoiceField, Object.assign({}, props));
      if (field.kind === "bool") {
        return h("div", { style: s.field },
          h("div", { style: s.checkRow },
            h("input", { id: NS + "-" + field.key, type: "checkbox", checked: !!value, disabled, onChange: (e) => onEdit(field.key, e.target.checked) }),
            h("label", { htmlFor: NS + "-" + field.key, style: s.label }, label),
            h(Hint, { text: hint })));
      }
      return h("div", { style: s.field },
        h(LabelRow, { htmlFor: NS + "-" + field.key, text: label, hint }),
        h("input", {
          id: NS + "-" + field.key,
          type: "text",
          inputMode: field.kind === "number" ? "numeric" : "text",
          value,
          disabled,
          spellCheck: false,
          style: s.input,
          onChange: (e) => onEdit(field.key, e.target.value),
        }));
    }

    function ConfigCard(props) {
      const t = props.t || ((key) => key);
      if (props.view === "summary") return t("desc");
      const cfg = props.cfg;
      const catalog = useCatalog(props.ctx);
      const skillCatalog = useSkillCatalog(props.skillsRemote);
      const [snap, setSnap] = React.useState(() => cfg.getSnapshot());
      React.useEffect(() => cfg.subscribe(() => setSnap(cfg.getSnapshot())), [cfg]);
      const [edits, setEdits] = React.useState({});
      const [busy, setBusy] = React.useState(false);
      const [error, setError] = React.useState(null);
      const [saved, setSaved] = React.useState(false);
      const [restored, setRestored] = React.useState(false);
      const [armed, setArmed] = React.useState(false);
      const armTimer = React.useRef(null);
      React.useEffect(() => () => { if (armTimer.current) clearTimeout(armTimer.current); }, []);
      const [advOpen, setAdvOpen] = React.useState(ADVANCED_OPEN);

      if (snap.status === "loading") return h("div", { style: s.note }, t("loading"));
      if (snap.status !== "ready") return h("div", { style: s.note }, t("unavailable"));

      const value = snap.value || {};
      const disabled = !snap.writable || busy;
      // The confirm window is one armed flag and one timer: every way out of it
      // runs through disarm(), so a stale timer can neither shorten the next
      // window nor fire after the click it belonged to.
      const disarm = () => {
        if (armTimer.current) { clearTimeout(armTimer.current); armTimer.current = null; }
        setArmed(false);
      };
      // noSchemaDefault leaves idleFoldMode out of a validated snapshot (it must
      // stay missing so buildConfig can read the legacy key). Show its descriptor
      // default instead of a blank select, and surface the old single number's
      // cold migration so the form does not claim a legacy session is off.
      const legacyIdle = Number(value.coldCompactAfterMinutes) > 0 ? Number(value.coldCompactAfterMinutes) : 0;
      const current = (field) => {
        if (Object.prototype.hasOwnProperty.call(edits, field.key)) return edits[field.key];
        if (field.key === "idleFoldMode" && value.idleFoldMode === undefined && legacyIdle) return "cold";
        if (field.key === "idleFoldAfterMinutes" && legacyIdle && !(Number(value.idleFoldAfterMinutes) > 0)) return String(legacyIdle);
        // field.default is already in display units (a percent default is "10",
        // not 0.1); only stored values go through norm()'s x100 scaling.
        const shown = value[field.key] === undefined ? field.default : norm(value[field.key], field.kind);
        return field.optional && shown === "0" ? "" : shown;
      };
      const edit = (key, next) => {
        disarm();
        setSaved(false);
        setRestored(false);
        setError(null);
        setEdits((prev) => Object.assign({}, prev, { [key]: next }));
      };
      const dirty = FIELDS.some((field) => Object.prototype.hasOwnProperty.call(edits, field.key) && !sameField(field, edits[field.key], value[field.key]));

      async function save() {
        disarm();
        const ops = [];
        // A mode without its idle time is not a usable setting: refuse before any
        // field loop can quietly skip the untouched empty box.
        const chosenMode = current(FIELDS.find((field) => field.key === "idleFoldMode"));
        const chosenMinutes = Object.prototype.hasOwnProperty.call(edits, "idleFoldAfterMinutes") ? edits.idleFoldAfterMinutes : current(FIELDS.find((field) => field.key === "idleFoldAfterMinutes"));
        if (chosenMode && chosenMode !== "off" && String(chosenMinutes).trim() === "") { setError(t("idleFoldMinutesRequired")); return; }
        for (const field of FIELDS) {
          if (!Object.prototype.hasOwnProperty.call(edits, field.key)) continue;
          const raw = edits[field.key];
          if (sameField(field, raw, value[field.key])) continue;
          let out = raw;
          if (field.optional && String(raw).trim() === "") {
            // The idle time is required as soon as either idle-fold mode is on;
            // leaving it blank under a chosen mode would save a mode with no delay.
            const mode = current(FIELDS.find((field) => field.key === "idleFoldMode"));
            if (field.key === "idleFoldAfterMinutes" && mode && mode !== "off") { setError(t("idleFoldMinutesRequired")); return; }
            ops.push({ op: "unset", path: [field.key] });
            continue;
          }
          if (field.kind === "number" || field.kind === "percent") {
            // An empty box is not zero. With a floor of 0 it would silently turn a
            // feature off ("Saved"), and 0 already has a meaning of its own here.
            // The advice has to fit the field: "enter 0 to turn it off" is a dead end
            // on a floor of 100, which is five of the nine numbers here.
            if (String(raw).trim() === "") {
              if (field.allowEmpty) {
                // An empty box on a field that opts in means 0 (which already carries
                // the "use the reminder threshold" meaning), not "off" or an error.
                out = 0;
              } else {
                const floor = field.min === undefined ? 1 : field.min;
                setError(field.min === 0
                  ? t("numberRequiredOff")
                  : t("numberRequiredMin").replace("{min}", String(floor)));
                return;
              }
            } else {
              const number = Number(String(raw).trim());
              // The floor comes from the schema (see the parity test): a form that
              // accepts what the plugin will quietly clamp back to its default is a
              // setting that reports "Saved" and does nothing.
              const min = field.min === undefined ? 1 : field.min;
              const max = field.kind === "percent" ? 100 : Number.POSITIVE_INFINITY;
              if (!Number.isFinite(number) || number < min || number > max) {
                setError(t(field.kind === "percent" ? "invalidPercent" : "invalidNumber")
                  .replace("{min}", String(min))
                  .replace("{max}", String(max)));
                return;
              }
              // Flooring 3.7 to 3 while the message says "a whole number" saves the
              // value and loses the intent. Say it instead.
              if (field.kind === "number" && !Number.isInteger(number)) {
                setError(t("integerRequired"));
                return;
              }
              // Shares live at 0.01% resolution; plain x/100 leaves IEEE noise
              // (16.4 -> 0.16399999999999998) in config.yaml for no reason.
              out = field.kind === "percent" ? Math.round(number * 100) / 10000 : number;
            }
          }
          // Empty is "not set" for every kind that holds text: a text box, a list,
          // and the two pickers whose empty value already reads as "follow the
          // session". Storing "" would write a value where the default is none.
          // Unset means "back to the schema default", so it is only the empty box
          // of a key whose default is empty. Where the default is not (the spill
          // list ships "read, glob"), an empty box is a value the user meant - and
          // unsetting it would put the default straight back in the box.
          if (field.kind !== "bool" && field.kind !== "number" && field.kind !== "percent" && String(field.default) === "" && String(raw).trim() === "") ops.push({ op: "unset", path: [field.key] });
          else ops.push({ op: "set", path: [field.key], value: out });
        }
        if (ops.length === 0) {
          setEdits({});
          return;
        }
        setBusy(true);
        setError(null);
        try {
          const ok = await cfg.mutate(ops, snap.revision);
          if (ok) {
            setEdits({});
            setSaved(true);
            setRestored(false);
          } else {
            setRestored(false);
            setError(t("saveFailed"));
          }
        } catch (err) {
          setError((err && err.message) || t("saveFailed"));
        } finally {
          setBusy(false);
        }
      }

      const normalGroups = GROUPS.filter((group) => group.label !== "advanced");
      const advancedGroup = GROUPS.find((group) => group.label === "advanced");
      const idleMode = String(current(FIELDS.find((field) => field.key === "idleFoldMode")) || "off");
      const idleWarn = idleMode === "warm" ? "idleWarnWarm" : idleMode === "cold" ? "idleWarnCold" : null;

      // 还原默认：两段式确认（与清理面板同款，4 秒不点自动收回）后，把每个字段的
      // 编辑态填回描述源给的默认值。它只改表单、不发任何请求：确认权在眼睛里——
      // 不想动的改回去，或按「放弃修改」原样退回；真正的生效交给现有的「保存」
      // 差量，与当前一致的键不会重写。
      const restore = () => {
        if (!armed) { setArmed(true); armTimer.current = setTimeout(disarm, 4000); return; }
        setSaved(false);
        setError(null);
        disarm();
        setEdits(Object.fromEntries(FIELDS.map((field) => [field.key, field.default])));
        setRestored(true);
        // 高级组默认折叠：把看不见的键填成默认值，等于让用户盲签。只要有它的键
        // 会变，就先把那块展开——改动在按「保存」之前就摆在眼前。
        if (advancedGroup && advancedGroup.fields.some((field) => !sameField(field, field.default, value[field.key]))) {
          ADVANCED_OPEN = true;
          setAdvOpen(true);
        }
      };

      const renderField = (field) => h(Field, { key: field.key, t, field, snap, catalog, skillCatalog, value: current(field), disabled, onEdit: edit });
      const groups = normalGroups.map((group) => h("div", { key: group.label, style: s.group },
        h("div", { style: s.groupTitle },
          t(group.label),
          group.label === "idle" && idleWarn ? h(Hint, { text: t(idleWarn), symbol: "!" }) : null),
        group.fields.map(renderField)));
      // The Advanced block: collapsed by default, its fields only built when expanded.
      // Collapsing is purely visual - the values still load and save through FIELDS.
      const advanced = advancedGroup ? h("div", { key: "advanced", style: s.group },
        h("div", { style: s.advHead },
          h("button", { type: "button", id: NS + "-advanced", style: s.advToggle, "aria-expanded": advOpen, onClick: () => { const next = !advOpen; ADVANCED_OPEN = next; setAdvOpen(next); } },
            h("span", { style: s.advCaret }, advOpen ? "▾" : "▸"),
            h("span", { style: s.groupTitle }, t("advanced"))),
          h(Hint, { text: t("advancedHint"), symbol: "!" })),
        advOpen ? h("div", { style: s.advBody }, advancedGroup.fields.map(renderField)) : null) : null;

      return h("div", { style: s.root },
        props.ctx ? h(UpdateCard, { t, updateRemote: props.updateRemote }) : null,
        h("div", { style: s.field },
          h(Field, { t, field: FIELDS[0], snap, catalog, value: current(FIELDS[0]), disabled, onEdit: edit })),
        groups,
        advanced,
        h("div", { style: s.footer },
          h("button", { type: "button", disabled: disabled || !dirty, style: Object.assign({}, s.btn, s.primary, disabled || !dirty ? { opacity: 0.5, cursor: "default" } : {}), onClick: save }, busy ? t("saving") : t("save")),
          h("button", { type: "button", disabled: disabled || !dirty, style: Object.assign({}, s.btn, s.ghost, disabled || !dirty ? { opacity: 0.5 } : {}), onClick: () => { disarm(); setEdits({}); setError(null); setSaved(false); setRestored(false); } }, t("discard")),
          h("button", { type: "button", disabled: disabled, style: Object.assign({}, s.btn, armed ? s.primary : s.ghost, disabled ? { opacity: 0.5, cursor: "default" } : {}), onClick: restore }, armed ? t("restoreConfirm") : t("restoreDefaults")),
          saved || restored ? h("span", { style: s.ok }, saved ? t("saved") : t(dirty ? "restoreDone" : "restoreSame")) : null,
          error ? h("span", { style: s.err }, error) : null,
          snap.writable ? null : h("span", { style: s.note }, t("readOnly"))));
    }


    /**
     * What the kernel row says and which button it offers.
     *
     * Pure, and exported for the tests: the states are the part worth pinning, and
     * the row itself is four elements. The kernel has a version of its own, so the
     * row answers "is the kernel behind this plugin" and not just "is there one":
     * a kernel left over from an older release used to read as 就绪 forever.
     */
    /**
     * A path that fits one line without losing the part that identifies it.
     *
     * The interesting end of these paths is the filename and the last directory, so
     * a long one drops its head - whole segments only, never half a name.
     */
    function shortPath(path, limit) {
      const cap = typeof limit === "number" ? limit : 56;
      if (typeof path !== "string" || path.length <= cap) return path;
      const cut = path.length - cap + 1;
      const rest = path.slice(cut);
      const at = rest.search(/[\\/]/);
      return "…" + (at >= 0 ? rest.slice(at) : rest);
    }

    /**
     * Which candidate a kernel came from, in words the settings page can print.
     *
     * This is the half a version number cannot tell: "本地构建 0.10.0" and
     * "设置页下载 0.10.0" run the same bytes but answer differently to "if I click
     * update, does anything change".
     */
    const SOURCE_LABEL = {
      config: "coreSourceConfig",
      targetRelease: "coreSourceBuild",
      targetDebug: "coreSourceDebug",
      bin: "coreSourcePackaged",
      downloaded: "coreSourceDownloaded",
      path: "coreSourcePath",
    };

    function kernelView(stat, t) {
      const kernel = stat && stat.kernel;
      // Nothing has arrived yet: a row of dots, no claim. A Host that has not been
      // reloaded answers in the *old* shape instead, which is worth a sentence -
      // an empty row there looks like a broken card rather than a stale one.
      const path = (kernel && kernel.path) || "";
      if (!stat) return { version: "…", note: null, tone: "note", action: "none", label: null, path, pathNote: null };
      if (!kernel) return { version: "…", note: t("coreReload"), tone: "note", action: "none", label: null, path, pathNote: null };
      const shown = kernel.version ? "v" + kernel.version : "—";
      // The path line answers the question the version cannot: which of the six
      // candidates this is, and therefore whether a download could change it.
      const source = SOURCE_LABEL[kernel.source];
      const pathNote = source ? t(source) + " · " + shortPath(path) : null;
      if (kernel.state === "missing") {
        return { version: "—", note: t("coreMissing"), tone: "note", action: "download", label: "coreDownload", path, pathNote: t("coreSlotPath").replace("{path}", shortPath(path)) };
      }
      if (kernel.state === "unsupported") return { version: "—", note: t("coreUnsupported"), tone: "note", action: "none", label: null, path, pathNote: null };
      if (kernel.state === "ready") return { version: shown, note: null, tone: "note", action: "none", label: null, path, pathNote };
      // stale and unknown are the same question asked with different certainty;
      // `fix` is what decides whether this page can do anything about it.
      const pinned = kernel.fix === "pinned";
      const warn = !pinned && kernel.state === "stale";
      return {
        version: shown,
        path,
        pathNote,
        // A pinned path is the user's own choice: the download would land in
        // binDir and lose to it, so say what to do instead of offering it.
        note: pinned
          ? t("corePinned")
          : kernel.state === "stale"
            ? t("coreStale").replace("{version}", kernel.expected || "")
            : t("coreUnknown"),
        tone: warn ? "warn" : "note",
        action: kernel.fix === "download" ? "download" : "none",
        label: "coreUpdate",
      };
    }

    /**
     * The update card. It owns two separate questions - is the plugin newer, and
     * is the kernel current - because they are answered from different places (a
     * release, and a file on disk) and fixed by different actions.
     */
    function UpdateCard(props) {
      const t = props.t || ((key) => key);
      // The namespace is mounted by this plugin's own apply; it cannot be a
      // declared injection (that would wait on itself). apply publishes the
      // mounted handle through updateRemote, so the card never touches the
      // guarded remote proxy directly (that read throws and blanks the page).
      const updateNs = props.updateRemote;
      const [remote, setRemote] = React.useState(() => (updateNs && typeof updateNs.get === "function" ? updateNs.get() : undefined));
      const [stat, setStat] = React.useState(null);
      const [checked, setChecked] = React.useState(null);
      const [busy, setBusy] = React.useState("");
      const [note, setNote] = React.useState(null);

      const refreshStatus = () => {
        if (!remote) return;
        remote.status().then((answer) => {
          if (answer && answer.ok) setStat(answer.value);
        }).catch(() => {});
      };
      React.useEffect(() => {
        if (!updateNs || typeof updateNs.subscribe !== "function") return undefined;
        setRemote(updateNs.get());
        return updateNs.subscribe(() => setRemote(updateNs.get()));
      }, [updateNs]);
      React.useEffect(() => { if (remote) refreshStatus(); }, [remote]);

      if (!remote) return null;

      const reason = (value) => (value && (value.message || value.reason)) || t("saveFailed");
      const run = async (kind, call) => {
        setBusy(kind);
        setNote(null);
        try {
          const answer = await call();
          if (!answer || !answer.ok) throw (answer && answer.error) || new Error("request failed");
          return answer.value;
        } catch (error) {
          setNote({ kind: "err", text: (error && error.message) || String(error) });
          return null;
        } finally {
          setBusy("");
        }
      };

      const check = async () => {
        const value = await run("check", () => remote.checkUpdate());
        if (!value) return;
        if (value.ok === false) {
          setNote({ kind: "err", text: coreReasonText(value, t) || t("checkFailed").replace("{reason}", reason(value)) });
          return;
        }
        setChecked(value);
      };
      const update = async () => {
        const value = await run("install", () => remote.installUpdate());
        if (!value) return;
        if (value.ok === false) {
          setNote({ kind: "warn", text: value.reason === "dev-link" ? t("updateDevHint") : t("updateFailed").replace("{reason}", reason(value)) });
          return;
        }
        if (value.hasUpdate === false) { setChecked(Object.assign({}, checked, { hasUpdate: false })); return; }
        setChecked(Object.assign({}, checked, { hasUpdate: false }));
        setNote({ kind: "ok", text: t("updateDone").replace("{version}", value.to) });
        refreshStatus();
      };
      const download = async () => {
        const value = await run("core", () => remote.downloadCore());
        if (!value) return;
        if (value.ok === false) {
          setNote({ kind: "err", text: coreReasonText(value, t) || t("coreFailed").replace("{reason}", reason(value)) });
          return;
        }
        // "Downloaded" is not "in use": the row above says which kernel runs, so
        // never claim a version it was never asked for.
        setNote({
          kind: "ok",
          text: value.takeover === false
            ? t("coreNoTakeover").replace("{version}", value.version).replace("{path}", value.chosen)
            : t("coreDone"),
        });
        refreshStatus();
      };

      const disabled = busy !== "";
      let action;
      if (busy === "check") {
        action = h("button", { type: "button", disabled: true, style: Object.assign({}, s.btn, s.ghost, { opacity: 0.5 }) }, t("updateChecking"));
      } else if (checked && checked.hasUpdate) {
        action = h("button", { type: "button", disabled: disabled, style: Object.assign({}, s.btn, s.primary, disabled ? { opacity: 0.5, cursor: "default" } : {}), onClick: update },
          busy === "install" ? t("updateInstalling") : t("updateNow").replace("{version}", checked.latest));
      } else {
        action = h("button", { type: "button", disabled: disabled, style: Object.assign({}, s.btn, s.ghost, disabled ? { opacity: 0.5 } : {}), onClick: check }, t("updateCheck"));
      }

      const pluginRow = h("div", { style: s.field },
        h("div", { style: s.row },
          h("span", { style: s.label }, t("updatePlugin")),
          h("span", { style: s.ver }, stat && stat.version ? "v" + stat.version : "…"),
          h("span", { style: s.grow }),
          action),
        checked && checked.hasUpdate ? h("div", { style: s.note }, t("updateAvailable").replace("{version}", checked.latest)) : null,
        checked && !checked.hasUpdate ? h("div", { style: s.note }, t("updateUpToDate")) : null);

      const core = kernelView(stat, t);
      const coreControl = core.action === "download"
        ? h("button", { type: "button", disabled: disabled, style: Object.assign({}, s.btn, s.primary, disabled ? { opacity: 0.5, cursor: "default" } : {}), onClick: download },
          busy === "core" ? t("coreDownloading") : t(core.label))
        : null;
      const coreRow = h("div", { style: s.field },
        h("div", { style: s.row },
          h("span", { style: s.label }, t("coreTitle")),
          h("span", { style: s.ver, title: core.path || undefined }, core.version),
          h("span", { style: s.grow }),
          coreControl),
        core.note ? h("div", { style: core.tone === "warn" ? s.warn : s.note }, core.note) : null,
        // Which file, and where it came from: the kernel row's answer to "is the
        // one running the one I think".
        core.pathNote ? h("div", { style: s.pathText, title: core.path }, core.pathNote) : null);

      return h("div", { style: s.group },
        h("div", { style: s.groupTitle }, t("updateTitle")),
        pluginRow,
        coreRow,
        note ? h("div", { style: note.kind === "ok" ? s.ok : note.kind === "warn" ? s.warn : s.err }, note.text) : null);
    }

    /**
     * The cleanup panel: one number and one button. The number is how many days
     * of tool-output spill to drop; the same action also removes every archive row
     * of a session that has been deleted from this machine. A destructive action,
     * so the button must be pressed twice (the second press within a few seconds).
     */
    function cleanupResultText(report, t) {
      const v = report || {};
      const whole = (value) => Math.max(0, Math.round(Number(value) || 0));
      const spills = whole(v.agedSpills) + whole(v.orphanSpills) + whole(v.agedStash) + whole(v.orphanStash);
      let text = t("cleanupDone")
        .replace("{sessions}", String(whole(v.orphanSessions)))
        .replace("{spills}", String(spills))
        .replace("{blocks}", String(whole(v.blocks)))
        .replace("{freed}", fmtSaved(v.freedBytes));
      if (v.orphansSkipped) text += t("cleanupSkipped");
      return text;
    }

    function CleanupCard(props) {
      const t = props.t || ((key) => key);
      const handle = props.cleanupRemote;
      const [remote, setRemote] = React.useState(() => (handle && typeof handle.get === "function" ? handle.get() : undefined));
      const [days, setDays] = React.useState("30");
      const [armed, setArmed] = React.useState(false);
      const [busy, setBusy] = React.useState(false);
      const [note, setNote] = React.useState(null);
      const timer = React.useRef(null);
      React.useEffect(() => {
        if (!handle || typeof handle.subscribe !== "function") return undefined;
        setRemote(handle.get());
        return handle.subscribe(() => setRemote(handle.get()));
      }, [handle]);
      React.useEffect(() => () => { if (timer.current) clearTimeout(timer.current); }, []);
      if (!remote) return null;
      const disarm = () => { setArmed(false); if (timer.current) { clearTimeout(timer.current); timer.current = null; } };
      const click = async () => {
        setNote(null);
        const raw = String(days).trim();
        const n = Number(raw);
        if (raw === "" || !Number.isInteger(n) || n < 0) { setNote({ kind: "err", text: t("cleanupInvalid") }); disarm(); return; }
        if (!armed) { setArmed(true); timer.current = setTimeout(disarm, 4000); return; }
        disarm();
        setBusy(true);
        try {
          const answer = await remote.run(n);
          if (!answer || !answer.ok) throw (answer && answer.error) || new Error(t("saveFailed"));
          setNote({ kind: "ok", text: cleanupResultText(answer.value, t) });
        } catch (error) {
          setNote({ kind: "err", text: t("cleanupFailed").replace("{reason}", (error && error.message) || String(error)) });
        } finally {
          setBusy(false);
        }
      };
      const label = busy ? t("cleanupRunning") : armed ? t("cleanupConfirm") : t("cleanupButton");
      return h("div", { style: s.group },
        h("div", { style: s.groupTitle }, t("cleanupTitle")),
        h("div", { style: s.field },
          h(LabelRow, { htmlFor: NS + "-cleanup-days", text: t("cleanupDays"), hint: t("cleanupDaysHint") }),
          h("div", { style: s.row },
            h("input", {
              id: NS + "-cleanup-days",
              type: "text",
              inputMode: "numeric",
              value: days,
              disabled: busy,
              spellCheck: false,
              style: Object.assign({}, s.input, { width: "120px", flex: "none" }),
              onChange: (e) => { setDays(e.target.value); disarm(); },
            }),
            h("button", {
              type: "button",
              disabled: busy,
              style: Object.assign({}, s.btn, armed ? s.primary : s.ghost, busy ? { opacity: 0.5, cursor: "default" } : {}),
              onClick: click,
            }, label))),
        note ? h("div", { style: note.kind === "ok" ? s.ok : s.err }, note.text) : null);
    }

    // ----------------------------------------------------------- health check
    // Two surfaces read one verdict: the panel in Settings (it also runs the full
    // check and writes the Markdown report) and the narrow row above the composer,
    // which appears only when something core is gone and never runs a check itself -
    // it reads the snapshot the panel left in Host memory.

    // The dock polls the cached verdict; the panel runs the full check. 30s is the
    // kernel row's own cadence: one in-memory object read, no IO, no child process.
    const HEALTH_POLL_MS = 30000;

    function healthStatusKey(status) {
      const text = String(status || "");
      return text.charAt(0).toUpperCase() + text.slice(1);
    }

    function healthTitleOf(id, t) {
      return t("health_" + id);
    }

    /**
     * The panel's view model: one summary line, the abnormal items spelled out, the
     * passive observations that have not fired yet, and the healthy ones folded into
     * a count. Pure, so the wording rules are testable without a render.
     */
    function healthRows(result, t) {
      const value = result && typeof result === "object" ? result : {};
      const items = Array.isArray(value.items) ? value.items : [];
      const tone = (status) => (status === "failed" ? "error" : status === "degraded" || status === "unknown" ? "warn" : "ok");
      const issues = items
        .filter((item) => item.status !== "ok" && item.status !== "unverified")
        .map((item) => ({
          id: item.id,
          status: item.status,
          tone: tone(item.status),
          label: t("healthStatus" + healthStatusKey(item.status)),
          title: healthTitleOf(item.id, t),
          detail: item.detail || "",
          loses: t("health_" + item.id + "Loses"),
          fix: t("health_" + item.id + "Fix"),
        }));
      const pending = items
        .filter((item) => item.status === "unverified")
        .map((item) => ({ id: item.id, title: healthTitleOf(item.id, t), detail: item.detail || "" }));
      const healthy = items.filter((item) => item.status === "ok").map((item) => healthTitleOf(item.id, t));
      const overall = value.overall || "degraded";
      const summary = t("healthSummary")
        .replace("{overall}", t("healthStatus" + healthStatusKey(overall)))
        .replace("{bad}", String(issues.length))
        .replace("{good}", String(healthy.length))
        .replace("{pending}", String(pending.length));
      const reportPath = (value.env && value.env.reportPath) || value.reportPath || "";
      return {
        overall,
        tone: tone(overall),
        summary,
        issues,
        pending,
        pendingNote: t("healthPendingNote"),
        okLine: healthy.length > 0 ? t("healthOkLine").replace("{count}", String(healthy.length)).replace("{titles}", healthy.join(" · ")) : t("healthNone"),
        reportPath,
        reportWritten: value.reportWritten !== false,
        stage: value.stage || "",
      };
    }

    /**
     * The failures a health row should speak for: core items that are not the kernel.
     * A missing or stale kernel already has its own row with a one-click fix (R26),
     * so repeating it here would be a second line saying the same thing.
     */
    function healthAlert(result) {
      const items = result && Array.isArray(result.items) ? result.items : [];
      const others = items.filter((item) => item.status === "failed" && item.id !== "kernel");
      if (others.length === 0) return null;
      return { count: others.length, first: others[0].id };
    }

    /** The row's one sentence. Pure: a snapshot in, a view out (or null). */
    function healthAlertView(alert, t) {
      if (!alert) return null;
      return {
        tone: "error",
        text: t("healthDock").replace("{n}", String(alert.count)).replace("{first}", healthTitleOf(alert.first, t)),
      };
    }

    /** The row as a row: no action button - the Host gives a plugin no way to open Settings. */
    function HealthAlertView(props) {
      const view = props.view;
      if (!view) return null;
      const row = props.row || {};
      const tint = "var(--dsw-alias-state-error-primary)";
      // The cross and the body are one dismissal (I61): same guarded closer when the
      // row brought one, the caller's own otherwise (a bare render in a test).
      const cross = row.close || props.onClose;
      return NoticeRow({
        tint,
        iconStyle: n.alertIcon,
        text: view.text,
        title: view.text,
        style: Object.assign({}, n.root, n.alert, { borderColor: tint }),
        attrs: { "data-adgc-health": "failed" },
        row,
        closeLabel: props.dismissLabel,
        onClose: cross,
      });
    }

    /**
     * The settings panel: run the full check when it opens (the user came here to find
     * out), show the verdict, and offer one button to run it again. The browser's own
     * half travels with the call - the Host cannot see slots or remote namespaces.
     */
    function HealthCard(props) {
      const t = props.t || ((key) => key);
      const handle = props.healthRemote;
      const findings = typeof props.findings === "function" ? props.findings : () => undefined;
      const [remote, setRemote] = React.useState(() => (handle && typeof handle.get === "function" ? handle.get() : undefined));
      const [result, setResult] = React.useState(null);
      const [busy, setBusy] = React.useState(false);
      const [error, setError] = React.useState("");
      const live = React.useRef(true);

      React.useEffect(() => {
        if (!handle || typeof handle.subscribe !== "function") return undefined;
        setRemote(handle.get());
        return handle.subscribe(() => setRemote(handle.get()));
      }, [handle]);

      const check = async (namespace) => {
        const target = namespace || remote;
        if (!target || typeof target.refresh !== "function") {
          setError(t("healthNoService"));
          return;
        }
        setBusy(true);
        setError("");
        try {
          let raw;
          try { raw = JSON.stringify(findings() || {}); } catch (failure) { raw = "{}"; }
          const answer = await target.refresh(raw);
          if (!answer || answer.ok !== true) throw (answer && answer.error) || new Error("refresh failed");
          if (live.current) setResult(answer.value || null);
        } catch (failure) {
          if (live.current) setError(t("healthFailed").replace("{reason}", (failure && failure.message) || String(failure)));
        } finally {
          if (live.current) setBusy(false);
        }
      };

      React.useEffect(() => {
        live.current = true;
        if (remote) check(remote);
        return () => { live.current = false; };
      }, [remote]);

      if (!handle) return null;
      const view = result ? healthRows(result, t) : null;
      const statusTone = (tone) => (tone === "error" ? s.err : tone === "warn" ? s.warn : s.ok);
      return h("div", { style: s.group },
        h("div", { style: s.groupTitle }, t("healthTitle")),
        h("div", { style: s.note }, t("healthDesc")),
        h("div", { style: s.row },
          h("span", { style: view ? statusTone(view.tone) : s.ver }, view ? view.summary : (busy ? t("healthRunning") : "—")),
          h("span", { style: s.grow }),
          h("button", {
            type: "button",
            disabled: busy,
            style: Object.assign({}, s.btn, s.ghost, busy ? { opacity: 0.5, cursor: "default" } : {}),
            onClick: () => check(remote),
          }, busy ? t("healthRunning") : t("healthRun"))),
        remote ? null : h("div", { style: s.warn }, t("healthNoService")),
        error ? h("div", { style: s.err }, error) : null,
        view ? h("div", { style: s.field },
          view.issues.length === 0 ? h("div", { style: s.ok }, t("healthNone")) : null,
          view.issues.map((item) => h("div", { key: item.id, style: s.healthItem },
            h("div", { style: s.row },
              h("span", { style: statusTone(item.tone) }, "[" + item.label + "]"),
              h("span", { style: s.label }, item.title)),
            h("div", { style: s.note }, t("healthActual") + "：" + item.detail),
            h("div", { style: s.note }, t("healthLoses") + "：" + item.loses),
            h("div", { style: s.note }, t("healthFix") + "：" + item.fix))),
          view.pending.length === 0 ? null : h("div", { style: s.field },
            h("div", { style: s.subLabel }, t("healthPending") + "（" + String(view.pending.length) + "）"),
            h("div", { style: s.note }, view.pendingNote),
            view.pending.map((item) => h("div", { key: item.id, style: s.note }, item.title + " · " + item.detail))),
          h("div", { style: s.note }, view.okLine)) : null,
        h("div", { style: s.note }, view && view.reportPath ? t("healthReportPath").replace("{path}", view.reportPath) : t("healthReportMissing")),
        h("div", { style: s.note }, t("healthReportHint")));
    }

    /**
     * The dock entry above the composer: a line only when something core is gone
     * (other than the kernel, which has its own row), read from the Host's cached
     * verdict every 30 seconds. Closing it is final for this page - a click anywhere on
     * the row, or on its cross - and the poll stops with it.
     */
    function HealthDock(props) {
      const t = typeof props.t === "function" ? props.t : ((key) => key);
      const handle = props.healthRemote;
      const [remote, setRemote] = React.useState(() => (handle && typeof handle.get === "function" ? handle.get() : undefined));
      const [result, setResult] = React.useState(null);
      const [closed, setClosed] = React.useState(false);

      React.useEffect(() => {
        if (!handle || typeof handle.subscribe !== "function") return undefined;
        setRemote(handle.get());
        return handle.subscribe(() => setRemote(handle.get()));
      }, [handle]);

      useRemotePoll({
        read: remote && typeof remote.snapshot === "function" ? () => remote.snapshot() : null,
        onTable: (answer) => { if (answer && answer.ok === true) setResult(answer.value || null); },
        everyMs: HEALTH_POLL_MS,
        times: Infinity,
        // The mount read always runs (it is what tells this row whether it has anything
        // to say); the 30-second ticks skip while the page is hidden.
        mountReadAlways: true,
        enabled: !closed,
        deps: [remote, closed],
      });

      // Closing is final for this page - the poll stops with it - and the cross and
      // the row's own body mean exactly the same thing (I61).
      const closeRow = () => setClosed(true);
      const row = useRowDismiss(closeRow);
      const view = healthAlertView(closed ? null : healthAlert(result), t);
      if (!view) return null;
      return h(HealthAlertView, { view, onClose: closeRow, dismissLabel: t("newsDismiss"), row });
    }

    function SettingsPage(props) {
      const t = props.t || ((key) => key);
      return h("div", { style: s.root },
        h("div", { style: s.head },
          h("div", { style: s.identity },
            h(AppIcon, { size: 40 }),
            h("div", { style: s.headText },
              h("div", { style: s.title }, t("title")),
              h("div", { style: s.desc }, t("desc"))))),
        props.cfg ? h(ConfigCard, { t, cfg: props.cfg, ctx: props.ctx, updateRemote: props.updateRemote, skillsRemote: props.skillsRemote }) : h("div", { style: s.note }, t("unavailable")),
        props.cleanupRemote ? h(CleanupCard, { t, cleanupRemote: props.cleanupRemote }) : null,
        props.healthRemote ? h(HealthCard, { t, healthRemote: props.healthRemote, findings: props.findings }) : null);
    }

    // <icon:begin>
    // Generated by scripts/gen-icon.mjs from the table that also writes assets/icon.svg -
    // do not edit by hand. One table, two drawings: the filled mark and the stroked glyph.
    const MARK = {
      app: {
        viewBox: "0 0 180 180",
        tile: { width: 180, height: 180, rx: 40, fill: "#1B2534" },
        ring: { x: 1, y: 1, width: 178, height: 178, rx: 39, stroke: "#33455C" },
        sheet: { d: "M50 44 H112 L130 62 V140 H50 Z", fill: "#1B2633", stroke: "#3A4C60", weight: 5 },
        fold: { d: "M112 44 L130 62 H112 Z", fill: "#F0B46B" },
        rules: [
          { x: 64, y: 78, width: 50, height: 8, rx: 4, fill: "#41566D" },
          { x: 64, y: 96, width: 40, height: 8, rx: 4, fill: "#41566D" },
          { x: 64, y: 114, width: 26, height: 8, rx: 4, fill: "#F0B46B" },
        ],
      },
      glyph: {
        viewBox: "0 0 24 24",
        weight: 1.7,
        paper: "M5 4h9l5 5v11H5z",
        fold: "M14 4v5h5",
        rules: ["M8.5 12.5h5", "M8.5 15.5h3"],
      },
    };
    // <icon:end>

    // The mark, filled, at the size the settings page can afford. Same drawing as the one
    // the plugin page loads (package.json's icon -> plugin/assets/icon.svg) and the one the
    // marketplace card shows (icon-180.png, which carries the SVG's hash so the check knows
    // which table rendered it). One table, three products.
    function AppIcon(props) {
      const size = (props && props.size) || 40;
      const app = MARK.app;
      return h("svg", { width: size, height: size, viewBox: app.viewBox, "aria-hidden": true },
        h("rect", { width: app.tile.width, height: app.tile.height, rx: app.tile.rx, fill: app.tile.fill }),
        h("rect", { x: app.ring.x, y: app.ring.y, width: app.ring.width, height: app.ring.height, rx: app.ring.rx, fill: "none", stroke: app.ring.stroke }),
        h("path", { d: app.sheet.d, fill: app.sheet.fill, stroke: app.sheet.stroke, strokeWidth: app.sheet.weight, strokeLinejoin: "round" }),
        h("path", { d: app.fold.d, fill: app.fold.fill }),
        app.rules.map((rule) => h("rect", { key: rule.y, x: rule.x, y: rule.y, width: rule.width, height: rule.height, rx: rule.rx, fill: rule.fill })));
    }

    // The slot glyph: the settings nav (the host passes size 16), the two banner rows at 13px.
    // Stroked in currentColor because a nav slot is a line icon slot and the banners sit
    // inside a row of text - a filled tile in either place reads as something that failed
    // to load. 16 is only the fallback for a caller that forgets to pass one.
    function CompactIcon(props) {
      const size = (props && props.size) || 16;
      const glyph = MARK.glyph;
      return h("svg", { width: size, height: size, viewBox: glyph.viewBox, fill: "none", stroke: "currentColor", strokeWidth: glyph.weight, strokeLinecap: "round", strokeLinejoin: "round", "aria-hidden": true },
        h("path", { d: glyph.paper }),
        h("path", { d: glyph.fold }),
        glyph.rules.map((d) => h("path", { key: d, d })));
    }

    // ------------------------------------------------------------- fold news
    // The banner above the composer: what a fold is doing, then what it did.
    // A click anywhere on it puts it away; hovering it pauses its countdown.
    // This file only decides how it reads; the numbers come from the Host
    // (lib/news-service.mjs) and nothing here writes to the conversation.

    const n = {
      // One line, the width of the composer card: the same width idiom the
      // shipped status strips use, so it lines up with the input box exactly.
      // The shipped dock entries' geometry: the composer stack is full width, so
      // the clearance and the dock inset are subtracted here and the row centred.
      root: { boxSizing: "border-box", flex: "none", width: "calc(100% - var(--dsh-composer-side-clearance) - var(--dsh-composer-side-clearance) - var(--dsh-composer-dock-inset) - var(--dsh-composer-dock-inset))", maxWidth: "calc(var(--dsh-composer-card-max-width, 760px) - var(--dsh-composer-dock-inset) - var(--dsh-composer-dock-inset))", margin: "0 auto", height: "30px", display: "flex", alignItems: "center", gap: "8px", padding: "0 8px 0 7px", overflow: "hidden", borderWidth: "1px", borderStyle: "solid", borderColor: "var(--dsw-alias-border-l1)", borderLeftWidth: "2px", borderRadius: "8px", background: "var(--dsw-alias-bg-layer-2)", color: "var(--dsw-alias-label-primary)", fontSize: "12px", lineHeight: "1.4", fontFamily: "var(--dsw-font-family)" },
      icon: { display: "inline-flex", flex: "none", alignItems: "center" },
      text: { flex: "1", minWidth: "0", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" },
      tick: { flex: "none", color: "var(--dsw-alias-label-tertiary)" },
      chip: { flex: "none", padding: "0 6px", borderRadius: "999px", border: "1px solid var(--dsw-alias-border-l1)", fontSize: "11px", lineHeight: "18px" },
      close: { flex: "none", width: "18px", height: "18px", padding: 0, display: "inline-flex", alignItems: "center", justifyContent: "center", fontSize: "14px", lineHeight: "1", cursor: "pointer", color: "var(--dsw-alias-label-tertiary)", background: "transparent", border: 0, borderRadius: "4px" },
      // Severity is the colour and the colour is the state: red only when nothing
      // can run at all, amber when a kernel is there but older than the plugin -
      // the settings card's own two tones for the same two answers. A tinted edge
      // rather than a filled block: the row sits directly above the composer.
      alert: { borderLeftWidth: "3px" },
      alertIcon: { display: "inline-flex", flex: "none", alignItems: "center" },
      // A button that fits the 30px row, wearing the settings card's primary
      // button: it is the same action, so it must not look like a different one.
      action: { flex: "none", height: "22px", padding: "0 10px", borderRadius: "var(--dsw-radius-md)", border: "1px solid transparent", cursor: "pointer", fontFamily: "inherit", fontSize: "11px", lineHeight: "20px", color: "var(--dsw-alias-label-primary-foreground)", background: "var(--dsw-alias-state-business-primary)" },
      actionBusy: { opacity: 0.5, cursor: "default" },
      // A quoted failure does not fit one 30px line (the English "held by another
      // process" sentence is ~130 characters): that one state may grow to two.
      alertTall: { height: "auto", minHeight: "30px", alignItems: "flex-start", paddingTop: "5px", paddingBottom: "5px" },
      textTall: { whiteSpace: "normal", lineHeight: "1.35" },
      // A plain reading in the composer's statistics row: the same size, line box
      // and tertiary colour the shipped pills and the context meter use, so it
      // sits between them without introducing a colour or a second type scale.
      stat: { display: "inline-flex", alignItems: "center", flex: "none", minWidth: 0, fontSize: "calc(var(--dsh-content-font-size-secondary, 13px) - 1px)", lineHeight: "calc(20px + var(--dsh-content-font-delta-secondary, 0px))", fontVariantNumeric: "tabular-nums", whiteSpace: "nowrap", color: "var(--dsw-alias-label-tertiary)" },
      // The strip is also the panel's door: the reading keeps its words and its
      // colour, and only the pointer and the open state say it is one control now.
      muteTrigger: { cursor: "pointer", padding: "0 4px", margin: "0 -4px", borderRadius: "4px", outline: "none" },
      muteTriggerOpen: { color: "var(--dsw-alias-label-primary)", background: "var(--dsw-alias-bg-layer-1)" },
      // A floating card above the strip. Fixed, not absolute: the composer clips its
      // own overflow, so a panel drawn inside it would be cut off at the first row
      // (see skillMuteSpot for the placement).
      mutePanel: { position: "fixed", zIndex: 40, boxSizing: "border-box", display: "block", width: "362px", padding: "10px 0 0", fontFamily: "var(--dsw-font-family)", fontSize: "12px", lineHeight: "1.6", textAlign: "left", whiteSpace: "normal", color: "var(--dsw-alias-label-secondary)", background: "var(--dsw-alias-bg-layer-2)", border: "1px solid var(--dsw-alias-border-l4)", borderRadius: "var(--dsw-radius-md)", boxShadow: "var(--dsw-shadow-lv2)" },
      muteHead: { display: "flex", alignItems: "baseline", gap: "8px", padding: "0 12px 7px", color: "var(--dsw-alias-label-primary)" },
      muteCount: { marginLeft: "auto", fontSize: "10px", color: "var(--dsw-alias-label-tertiary)" },
      // The panel's subtitle: the strip's old hover detail, now a quiet second line.
      muteSubtitle: { padding: "0 12px 7px", fontSize: "10px", lineHeight: "1.5", color: "var(--dsw-alias-label-tertiary)" },
      muteFilter: { padding: "0 12px 8px" },
      muteInput: { boxSizing: "border-box", width: "100%", padding: "3px 8px", fontSize: "11px", fontFamily: "var(--dsw-font-family)", color: "var(--dsw-alias-label-primary)", background: "var(--dsw-alias-bg-layer-1)", border: "1px solid var(--dsw-alias-border-l4)", borderRadius: "4px", outline: "none" },
      // A flex column of rows that each keep their own height, and the same reason the
      // settings picker gives: a grid whose auto rows shrink to an ellipsizing item's
      // content collapses a long list into slivers.
      muteList: { display: "flex", flexDirection: "column", maxHeight: "216px", overflowY: "auto", borderTop: "1px solid var(--dsw-alias-border-l1)", borderBottom: "1px solid var(--dsw-alias-border-l1)" },
      muteRow: { flex: "none", display: "flex", alignItems: "baseline", gap: "8px", padding: "5px 12px", cursor: "pointer" },
      muteCheck: { flex: "none", width: "12px", height: "12px", margin: 0, position: "relative", top: "1px", accentColor: "var(--dsw-alias-state-business-primary)" },
      // Only the name gives way when long: short names keep their width so the source
      // label still sits right beside them, and long names ellipsize instead of pushing
      // the state and × out of the fixed-width panel.
      muteName: { minWidth: 0, flex: "0 1 auto", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", color: "var(--dsw-alias-label-primary)" },
      muteSrc: { flex: "none", fontSize: "10px", whiteSpace: "nowrap", color: "var(--dsw-alias-label-tertiary)" },
      muteState: { flex: "none", marginLeft: "auto", fontSize: "10px", whiteSpace: "nowrap", color: "var(--dsw-alias-label-tertiary)" },
      muteDrop: { flex: "none", alignSelf: "center", padding: "0 2px", font: "inherit", fontSize: "13px", lineHeight: 1, cursor: "pointer", color: "var(--dsw-alias-label-tertiary)", background: "transparent", border: "none" },
      muteEmptyText: { padding: "5px 12px", fontSize: "11px", color: "var(--dsw-alias-label-tertiary)" },
      muteFoot: { padding: "7px 12px 9px", fontSize: "10px", lineHeight: "1.7", color: "var(--dsw-alias-label-tertiary)" },
      muteReset: { padding: 0, font: "inherit", cursor: "pointer", color: "var(--dsw-alias-state-business-primary)", background: "transparent", border: "none", textDecoration: "underline", textUnderlineOffset: "2px" },
    };

    /**
     * One remote table, read on a rhythm.
     *
     * `read()` answers the table - a throw is handed on as null - and `onTable` gets
     * every answer that lands while the component is still mounted. `everyMs` is the
     * beat; `times` is how many reads one run makes before it stops on its own
     * (Infinity: until the deps change or the component unmounts), one read in flight
     * at a time. `enabled: false` parks the whole thing without reading.
     *
     * A tick on a hidden page is not made: no read, none of `times` spent, and the next
     * beat simply looks again - what was skipped is not caught up when the page comes
     * back. The one read that does run on a hidden page is the mount read of a dock
     * that needs it to know whether it has anything to say (`mountReadAlways`); a
     * 1-second dock's first read is just its first tick, so it waits like the rest.
     */
    function useRemotePoll(opts) {
      const read = typeof opts.read === "function" ? opts.read : null;
      const onTable = typeof opts.onTable === "function" ? opts.onTable : null;
      const parked = opts.enabled === false || !read || !onTable;
      React.useEffect(() => {
        if (parked) return undefined;
        let live = true;
        let timer = null;
        let left = opts.times;
        let first = true;
        const schedule = () => { if (live) timer = setTimeout(tick, opts.everyMs); };
        const tick = async () => {
          timer = null;
          if (!live) return;
          const mountRead = first;
          first = false;
          if (!(mountRead && opts.mountReadAlways === true) && typeof document !== "undefined" && document.visibilityState === "hidden") { schedule(); return; }
          let table = null;
          try { table = await read(); } catch (error) { table = null; }
          if (!live) return;
          onTable(table);
          left -= 1;
          if (left > 0) schedule();
        };
        tick();
        return () => { live = false; if (timer !== null) clearTimeout(timer); };
      }, opts.deps);
    }

    /**
     * The tint a notice row takes under the pointer: one layer up from the row's
     * own, and the row's own layer when the Host has no third one. A token that
     * resolves to nothing silently takes the colour away - the state-warning-primary
     * lesson - so the fallback is written into the value, never left to chance.
     */
    const ROW_HOVER_BG = "var(--dsw-alias-bg-layer-3, var(--dsw-alias-bg-layer-2))";

    /**
     * How far the pointer may travel between press and release and still count as a
     * click. Four pixels is the desktop's own answer - Windows begins a drag at four
     * (SM_CXDRAG's default) - so selecting the sentence is not a dismissal.
     */
    const CLICK_SLOP_PX = 4;

    /**
     * The one way a button-less notice row closes (I61).
     *
     * Three rows have no action button and, until now, only one exit: the 18px cross.
     * The mechanics live here once - a pointer, a tint that says the row is the
     * target, and the two things a click must not be: a drag (that was a selection)
     * and a click on a button inside the row (that button owns it, and a second
     * dismissal would be a second write to the archive). `hovered` is for the row
     * that already has a mouse state of its own - the news strip pauses its countdown
     * under the pointer - so one state keeps one meaning. `style` matters as much as
     * the handlers: an unhovered row must not carry `background: undefined`, which
     * would erase the layer the row is drawn on.
     */
    function useRowDismiss(onClose, options) {
      const opts = options || {};
      const [inside, setInside] = React.useState(false);
      const press = React.useRef(null);
      const busy = React.useRef(false);
      const close = typeof onClose === "function" ? onClose : null;
      if (!close) return { style: null };
      const live = typeof opts.hovered === "boolean" ? opts.hovered : inside;
      // One guarded closer for the row and for its cross: a dismissal that is still
      // in flight owns the next click too, whichever surface it came from.
      const run = () => {
        if (busy.current) return;
        const answer = close();
        if (answer && typeof answer.then === "function") {
          busy.current = true;
          const release = () => { busy.current = false; };
          answer.then(release, release);
        }
      };
      return {
        style: live ? { cursor: "pointer", background: ROW_HOVER_BG } : { cursor: "pointer" },
        close: run,
        onMouseEnter: () => { setInside(true); if (typeof opts.onEnter === "function") opts.onEnter(); },
        onMouseLeave: () => { setInside(false); press.current = null; if (typeof opts.onLeave === "function") opts.onLeave(); },
        onMouseDown: (event) => {
          press.current = event && typeof event.clientX === "number" && typeof event.clientY === "number"
            ? { x: event.clientX, y: event.clientY }
            : null;
        },
        onClick: (event) => {
          const from = press.current;
          press.current = null;
          if (!rowClickLands(event, from)) return;
          run();
        },
      };
    }

    /**
     * Does this click land on the row itself? The two refusals, as one question - so
     * the rule is checkable without a renderer, and the renderer cannot answer it
     * three slightly different ways: a click that came out of a button (that button
     * owns it), and a press that travelled (that was a selection, not a click).
     */
    function rowClickLands(event, press) {
      const target = event && event.target;
      if (target && typeof target.closest === "function" && target.closest("button")) return false;
      if (!press || !event || typeof event.clientX !== "number" || typeof event.clientY !== "number") return true;
      return Math.abs(event.clientX - press.x) <= CLICK_SLOP_PX && Math.abs(event.clientY - press.y) <= CLICK_SLOP_PX;
    }

    /** The handlers a dismissable row hands its <div>; an empty bag when it has none. */
    function rowHandlers(row) {
      const from = row || {};
      const out = {};
      for (const name of ["onClick", "onMouseDown", "onMouseEnter", "onMouseLeave"]) {
        if (typeof from[name] === "function") out[name] = from[name];
      }
      return out;
    }

    /**
     * One notice row: role=status, a live region, the tinted icon, the sentence and
     * the cross are written once here. I61 rides along: a row without an action
     * button is the whole target (its `row` handlers); a row with one keeps only its
     * two exits, because its body sits beside a button that means something else.
     * `attrs` is the row's own data-* hook, `extra` the bits between the sentence and
     * the cross (chip, elapsed), and `action` the optional button.
     */
    function NoticeRow(props) {
      const row = props.action ? {} : props.row || {};
      const kids = [
        h("span", { style: Object.assign({}, props.iconStyle, { color: props.tint }), "aria-hidden": true }, h(CompactIcon, { size: 13 })),
        h("span", Object.assign({ style: props.textStyle || n.text }, props.textTitle === undefined ? null : { title: props.textTitle }), props.text),
      ];
      if (props.extra) kids.push(...props.extra);
      if (props.action) kids.push(props.action);
      kids.push(h("button", { type: "button", "aria-label": props.closeLabel, title: props.closeLabel, onClick: props.onClose, style: n.close }, "×"));
      return h("div", Object.assign({
        role: "status",
        "aria-live": "polite",
      }, props.attrs, {
        title: props.title,
        style: Object.assign({}, props.style, row.style),
      }, rowHandlers(row)), ...kids);
    }

    /** 34k / 1.2M: a token count read in one glance. */
    function fmtTokens(value) {
      const total = Number(value) || 0;
      if (total < 1000) return String(total);
      if (total < 1000000) {
        const k = Math.round(total / 100) / 10;
        return (Number.isInteger(k) ? String(k) : k.toFixed(1)) + "k";
      }
      const m = Math.round(total / 100000) / 10;
      return (Number.isInteger(m) ? String(m) : m.toFixed(1)) + "M";
    }

    /**
     * A token saving read short: 999 / 1.2k / 3.4M / 1.0B / 2.5T.
     *
     * One decimal from k up, and a rounding that reaches 1000 of a unit promotes
     * to the next one: 999,960 reads 1.0M, never 1000.0k.
     */
    function fmtSaved(value) {
      let total = Math.max(0, Math.round(Number(value) || 0));
      if (total < 1000) return String(total);
      const units = ["k", "M", "B", "T"];
      let index = 0;
      let scaled = total / 1000;
      let text = scaled.toFixed(1);
      while (Number(text) >= 1000 && index < units.length - 1) {
        index += 1;
        scaled /= 1000;
        text = scaled.toFixed(1);
      }
      return text + units[index];
    }

    /**
     * The share of this request served from cache, in whole percent.
     *
     * The three buckets are mutually exclusive: inputTokens is the *uncached* new
     * input, and the billed input is their sum. No usage reported -> null, which
     * renders as no chip at all; a provider that says nothing has not said "no hit".
     */
    function cacheRate(usage) {
      if (!usage || typeof usage !== "object") return null;
      const bucket = (value) => {
        const size = Number(value);
        return Number.isFinite(size) && size > 0 ? size : 0;
      };
      const billed = bucket(usage.inputTokens) + bucket(usage.cacheReadTokens) + bucket(usage.cacheWriteTokens);
      if (billed <= 0) return null;
      return Math.round((bucket(usage.cacheReadTokens) / billed) * 100);
    }

    /** Whether this Session is mid-run: the only signal the banner polls on. */
    function selectRunning(snapshot) {
      return !!(snapshot && snapshot.running);
    }

    /** A Remote answer's payload, or null for a failure (the envelope is {ok,value|error}). */
    function newsTableOf(answer) {
      if (!answer || answer.ok !== true) return null;
      const value = answer.value;
      return value && typeof value === "object" && value.sessions ? value : null;
    }

    /** The ledger's table, unwrapped from the same {ok,value} envelope. */
    function statsTableOf(answer) {
      if (!answer || answer.ok !== true) return null;
      const value = answer.value;
      return value && typeof value === "object" && value.sessions ? value : null;
    }

    /** One Session's counters out of the ledger table, or null. */
    function statsOf(table, sessionId) {
      return table && table.sessions ? table.sessions[sessionId] || null : null;
    }

    /**
     * The strip's reading, as data: 折 x 裁 y 压 z, in that order, separated by
     * spaces. A count appears only when it is above zero; the saving appears as
     * soon as either act has happened. Neither -> null: there are no words to
     * show, and the dock keeps only its caret as the door to the skill panel.
     */
    function statsLine(record, t) {
      if (!record) return null;
      const counter = (value) => {
        const number = Math.round(Number(value) || 0);
        return number > 0 ? number : 0;
      };
      const folds = counter(record.folds);
      const slims = counter(record.slims);
      if (folds === 0 && slims === 0) return null;
      const foldSaved = counter(record.foldSaved);
      const slimSaved = counter(record.slimSaved);
      const parts = [];
      if (folds > 0) parts.push(t("statsFolds").replace("{count}", String(folds)));
      if (slims > 0) parts.push(t("statsSlims").replace("{count}", String(slims)));
      parts.push(t("statsSaved").replace("{tokens}", fmtSaved(foldSaved + slimSaved)));
      return {
        text: parts.join(" "),
        title: t("statsDetail")
          .replace("{fold}", fmtSaved(foldSaved))
          .replace("{slim}", fmtSaved(slimSaved))
          .replace("{segments}", String(counter(record.segments)))
          .replace("{lossy}", String(counter(record.lossy))),
      };
    }

    /**
     * The cache share as a chip: the one number that tells a warm fold from a cold
     * one. It always prints the real share, "cache N%", however low - a low share is
     * still a share, and calling a 14% reuse "no cache hit" read as nothing reused.
     * `tone` still flags a low share for the eye; the exact read/write buckets stay
     * in the hover bill.
     * No usage reported -> no chip at all (never a fabricated 0%).
     */
    function cacheChip(record, t) {
      const rate = cacheRate(record && record.usage);
      if (rate === null) return null;
      return { text: t("newsCacheHit").replace("{rate}", String(rate)), tone: rate >= 60 ? "hit" : "miss" };
    }

    /** The full bill, on hover only: the banner states the outcome, not the invoice. */
    function billTitle(record, t) {
      const parts = [];
      const usage = record.usage;
      if (usage) {
        parts.push(t("newsCost")
          .replace("{input}", fmtTokens(usage.inputTokens))
          .replace("{cache}", fmtTokens(usage.cacheReadTokens))
          .replace("{write}", fmtTokens(usage.cacheWriteTokens))
          .replace("{out}", fmtTokens(usage.outputTokens)));
      }
      if (record.warm === true) parts.push(t("newsRouteWarm"));
      else if (record.warm === false) parts.push(t("newsRouteCold"));
      if (record.startedAt && record.endedAt) {
        parts.push(t("newsTook").replace("{sec}", String(Math.max(0, Math.round((record.endedAt - record.startedAt) / 100) / 10))));
      }
      if (record.model) parts.push(record.model);
      if (record.block) parts.push(t("newsBlock").replace("{block}", record.block));
      if (Array.isArray(record.turns) && record.turns.length === 2) {
        parts.push(t("newsTurns").replace("{from}", String(record.turns[0])).replace("{to}", String(record.turns[1])));
      }
      return parts.join(" · ");
    }

    /**
     * What the banner says, as data - three states and nothing else: a fold in
     * flight (with the seconds it has taken), a fold that landed (with the cache
     * share), a fold that did not land (with the reason). Null: nothing to show.
     */
    function describeNews(record, t, now) {
      if (!record || !record.phase || record.phase === "idle") return null;
      const clock = typeof now === "number" ? now : Date.now();
      if (record.phase === "working") {
        const parts = [t("newsWorking")];
        if (record.messages) parts.push(t("newsMessages").replace("{messages}", String(record.messages)));
        if (record.before) parts.push(t("newsAbout").replace("{tokens}", fmtTokens(record.before)));
        return {
          tone: "working",
          text: parts.join(" · "),
          chip: null,
          elapsed: Math.max(0, Math.round((clock - (Number(record.startedAt) || clock)) / 1000)),
          title: "",
        };
      }
      if (record.outcome === "folded") {
        let text = t("newsFolded").replace("{messages}", String(record.messages || 0));
        if (record.before && record.after) {
          text += " · " + t("newsTokens").replace("{before}", fmtTokens(record.before)).replace("{after}", fmtTokens(record.after));
        }
        return { tone: "folded", text, chip: cacheChip(record, t), elapsed: null, title: billTitle(record, t) };
      }
      // The server's reasons often end with their own "the conversation was not
      // changed"; the sentence already says that, so the tail is dropped.
      const reason = record.reason ? String(record.reason).replace(/[;,]?\s*(the conversation (was not changed|is unchanged)\.?)$/i, "") : "";
      const head = reason ? t("newsNothing") + t("newsReason").replace("{reason}", reason) : t("newsNothing");
      return { tone: "unchanged", text: head + " · " + t("newsUnchanged"), chip: null, elapsed: null, title: "" };
    }

    /**
     * The dock entry. It polls only while this Session is running, then twice
     * more - the fold lands inside the step it began, and the last answer can
     * arrive after the run ends. Idle Sessions cost nothing.
     */
    /** The banner's visible state: one record plus where that record is in its own short life. */
    function createNewsState() {
      return { seeded: false, shown: "", record: null, expired: "", closed: "", history: "" };
    }

    /**
     * Fold one poll into the banner state. Pure, so the rules that matter are
     * testable in isolation: a fold that already finished before the first look is
     * history and is never replayed; a fold still in flight is a live fact and is
     * shown at once; the same id updates in place (working -> done); a new id
     * replaces the old one and clears its dismissal. A session with nothing to say
     * yields no record - so a switched-to idle session shows nothing, never the
     * previous session's fold.
     */
    function newsNext(state, table, sessionId) {
      const next = table && table.sessions ? table.sessions[sessionId] : null;
      if (!next || !next.phase || next.phase === "idle") {
        return state.seeded ? state : Object.assign({}, state, { seeded: true });
      }
      const id = next.id || "";
      if (!state.seeded) {
        // A fold that already finished before this dock mounted is history, not
        // news: remember it by id so the one follow-up poll this dock always
        // makes after a run cannot surface the same finished fold a second later.
        const historical = next.phase !== "working";
        return Object.assign({}, state, {
          seeded: true,
          shown: id,
          record: historical ? null : next,
          expired: historical ? id : "",
          history: historical ? id : "",
        });
      }
      if (id !== state.shown) {
        return { seeded: true, shown: id, record: next, expired: "", closed: "", history: "" };
      }
      // The same pre-existing id stays silent. A live fold that began after the
      // mount still updates in place (working -> done) and shows.
      if (state.history === id) return state;
      return Object.assign({}, state, { record: next });
    }

    /**
     * The banner as a row. Pure: given a view and a fade it renders, or returns
     * null. Everything that depends on time lives in the dock below.
     */
    function FoldNewsView(props) {
      const view = props.view;
      if (!view) return null;
      const t = props.t;
      const row = props.row || {};
      const cross = row.close || props.onDismiss;
      const tint = view.tone === "working"
        ? "var(--dsw-alias-state-business-primary)"
        : view.tone === "folded"
          ? "var(--dsw-alias-state-success-primary)"
          : "var(--dsw-alias-state-warn-primary)";
      const chipTint = view.chip && view.chip.tone === "hit"
        ? "var(--dsw-alias-state-success-primary)"
        : "var(--dsw-alias-label-tertiary)";
      return NoticeRow({
        tint,
        iconStyle: n.icon,
        text: view.text,
        title: view.title || undefined,
        style: Object.assign({}, n.root, { borderLeftColor: tint, opacity: props.opacity, transition: props.transition }),
        attrs: { "data-adgc-news": view.tone },
        row,
        extra: [
          view.chip ? h("span", { style: Object.assign({}, n.chip, { color: chipTint }) }, view.chip.text) : null,
          view.elapsed === null ? null : h("span", { style: n.tick, "aria-hidden": true }, t("newsElapsed").replace("{sec}", String(view.elapsed))),
        ],
        closeLabel: t("newsDismiss"),
        onClose: cross,
      });
    }

    /**
     * The dock entry. It polls while a run is in flight (once a second), then once
     * more after the run ends - the fold lands inside the step it began, and the
     * answer can arrive after `running` goes false. An idle session costs two calls
     * in total, at mount, and nothing after.
     */
    function FoldNewsDock(props) {
      const t = typeof props.t === "function" ? props.t : ((key) => key);
      const sessionId = typeof props.sessionId === "string" ? props.sessionId : "";
      const latest = typeof props.latest === "function" ? props.latest : null;
      // One stable selector, not a fresh closure per render; the guard keeps the
      // unit-test mount (no hook runtime) able to render this entry.
      const running = typeof props.useSession === "function" ? props.useSession(selectRunning) : false;
      const [news, setNews] = React.useState(createNewsState);
      const [held, setHeld] = React.useState(false);
      const [entered, setEntered] = React.useState(false);
      const [, setClock] = React.useState(0);
      // A paused countdown, tagged with the record it belongs to ({id, ms}), so a
      // leftover pause from the previous fold can never shorten the next one.
      const pause = React.useRef(null);
      const reduceMotion = typeof window !== "undefined" && typeof window.matchMedia === "function" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;

      // A different session never inherits the previous one's banner: the panel is
      // reused across switches, so this cannot be left to unmount.
      React.useEffect(() => { setNews(createNewsState()); setHeld(false); }, [sessionId]);

      useRemotePoll({
        read: latest,
        onTable: (table) => setNews((prev) => newsNext(prev, table, sessionId)),
        everyMs: 1000,
        // Not running: this poll plus one more, then stop.
        times: running ? Infinity : 2,
        enabled: Boolean(sessionId),
        deps: [latest, sessionId, running],
      });

      // The seconds on the working line tick once a second, and stop when it lands.
      React.useEffect(() => {
        if (!news.record || news.record.phase !== "working") return undefined;
        const id = setInterval(() => setClock((value) => value + 1), 1000);
        return () => clearInterval(id);
      }, [news.record && news.record.id, news.record && news.record.phase]);

      // A finished fold clears itself: 8s when it landed, 20s when it did not.
      // Hover pauses the countdown (the remainder is kept); close drops it at once.
      React.useEffect(() => {
        const record = news.record;
        if (!record || record.phase !== "done" || held) return undefined;
        const total = record.outcome === "folded" ? 8000 : 20000;
        const paused = pause.current && pause.current.id === record.id ? pause.current.ms : null;
        const wait = typeof paused === "number" ? paused : total;
        const began = Date.now();
        const id = setTimeout(() => setNews((prev) => (prev.record && prev.record.id === record.id ? Object.assign({}, prev, { expired: record.id }) : prev)), wait);
        return () => { clearTimeout(id); pause.current = { id: record.id, ms: Math.max(0, wait - (Date.now() - began)) }; };
      }, [news.record && news.record.id, news.record && news.record.phase, news.record && news.record.outcome, held]);

      // A fresh record fades in over 140ms, and does not when the OS asks for less motion.
      React.useEffect(() => {
        setEntered(reduceMotion);
        if (reduceMotion) return undefined;
        const id = setTimeout(() => setEntered(true), 16);
        return () => clearTimeout(id);
      }, [news.record && news.record.id]);

      const closeRow = () => setNews((prev) => Object.assign({}, prev, { closed: prev.record ? prev.record.id : "" }));
      // The strip's hover already means "paused": it is the same state that tints the
      // row, so a hovered banner looks held and a clicked one goes away (I61).
      const row = useRowDismiss(closeRow, { hovered: held, onEnter: () => setHeld(true), onLeave: () => setHeld(false) });
      const view = describeNews(news.record, t, Date.now());
      const drawn = Boolean(view && news.record && !(news.record.id && (news.record.id === news.expired || news.record.id === news.closed)));
      // A row that left the screen is not held any more: the pointer never left it,
      // so nothing else would clear the hold - and a stuck hold suspends the next
      // banner's countdown, pinning it open for the rest of the session.
      React.useEffect(() => { if (!drawn) setHeld(false); }, [drawn]);
      if (!view || !news.record) return null;
      if (news.record.id && (news.record.id === news.expired || news.record.id === news.closed)) return null;
      return h(FoldNewsView, {
        view, t,
        opacity: entered ? 1 : 0,
        transition: reduceMotion ? "none" : "opacity 140ms ease-out",
        onDismiss: closeRow,
        row,
      });
    }

    // -------------------------------------------------------- the kernel line
    // Everything this plugin does - folding, trimming, reading the archive - runs
    // in the kernel, so two states make the whole package look broken or stale and
    // neither says so anywhere the user is looking: no kernel at all (every tool
    // fails, nothing is trimmed) and a kernel older than the plugin (it runs, but a
    // version behind - what a git update of the plugin leaves behind). The settings
    // card that explains both is the last place anyone looks, so the composer says
    // it first: one row, two severities, and only two ways out - the button, or the
    // cross. Nothing is fetched until the button is clicked; a row is not a licence
    // to pull 3 MB.
    const KERNEL_POLL_MS = 30000;
    const KERNEL_DONE_MS = 6000;

    /**
     * What is wrong with the kernel in a way this page could fix: "missing",
     * "stale", or null.
     *
     * `fix` matters as much as `state`: a path pinned by config, or a platform with
     * no prebuilt kernel, is nothing a download from here would change, and a button
     * that cannot help is worse than no button.
     *
     * The kind comes back rather than a boolean because the two broken states are not
     * one sentence: nothing installed means nothing works (red, verb "安装"), while a
     * kernel older than the plugin still folds (amber, verb "更新"). Copy, verb and
     * colour are all read off this one value, so they cannot disagree.
     */
    function kernelGap(stat) {
      const kernel = stat && stat.kernel;
      if (!kernel || kernel.fix !== "download") return null;
      return kernel.state === "missing" || kernel.state === "stale" ? kernel.state : null;
    }

    /** What the row says while the kernel is only missing or only older. */
    function kernelLine(gap, kernel, t) {
      if (gap !== "stale") return t("kernelMissing");
      return t("kernelStale")
        .replace("{version}", (kernel && kernel.version) || "")
        .replace("{expected}", (kernel && kernel.expected) || "");
    }

    /**
     * The reasons a kernel download or a version check can name, each as its own
     * sentence; null for everything else. One table for both surfaces - the card and
     * the composer line would otherwise describe the same failure two ways, and the
     * second copy is the one that goes stale.
     *
     * "Not published" and "could not reach GitHub" are different sentences on
     * purpose: the first sends the user to look for a release that exists, the second
     * tells them to try again later. Printing one for the other is the failure this
     * table exists to prevent (R25's rule about not calling one outcome another).
     */
    function coreReasonText(value, t) {
      const reason = value && value.reason;
      if (reason === "unsupported-platform") return t("coreUnsupported");
      if (reason === "kernel-busy") return t("coreBusy");
      if (reason === "no-release") {
        const version = value && value.version;
        return version ? t("coreNoRelease").replace("{version}", version) : t("coreNoReleasePlain");
      }
      // The release could not be fetched at all: a network sentence, never "not
      // published" (R25's rule about not calling one failure another).
      if (reason === "no-network") return t("coreNoNetwork");
      if (reason === "rate-limited") return t("coreRateLimited");
      return null;
    }

    /**
     * What to say once the bytes are in, given the kind of row the click was made on.
     * "Downloaded" is only "installed" when the file became the kernel that runs - a
     * line above the composer may not claim a version nobody will execute (R25), so
     * it says what the settings card says.
     */
    function kernelInstalledText(value, t, kind) {
      if (value && value.takeover === false) {
        return t("coreNoTakeover").replace("{version}", value.version || "").replace("{path}", value.chosen || "");
      }
      // A kernel that was not there was installed; one that was there was updated -
      // and the second sentence is the settings card's, so the same swap is worded
      // once for both surfaces.
      return kind === "stale" ? t("coreDone") : t("kernelInstalled");
    }

    /** The same failure as the banner says it: one of the three, or the raw reason. */
    function kernelInstallFailure(value, t) {
      const named = coreReasonText(value, t);
      if (named) return named;
      const detail = value && (value.message || value.reason);
      return detail ? t("kernelFailed").replace("{reason}", detail) : t("kernelFailedPlain");
    }

    /**
     * The row as KernelBannerView will draw it, decided in one place.
     *
     * The phase machine (idle -> installing -> installed | failed, plus the user's own
     * "closed") stays in KernelDock because it needs timers and effects. The question
     * "given this phase and this kernel, what does the row say and how does it look" is
     * pure and used to live inline in the component, where only a render could test it.
     * It lives here now: a snapshot in, a view out (or null when there is no row).
     *
     * Colour and verb are read off the same gap value the row is about (R26): an
     * installed or installing row keeps the colour of the click that started it
     * (acted = intent || gap); a live failure and the idle row take theirs from the
     * kernel as it is now. One value decides words, verb and colour, so they cannot
     * disagree. A failure whose gap is gone says nothing: there is no next step.
     */
    function kernelBannerView({ phase, gap, intent, kernel, takeover, note }, t) {
      const idle = phase === "idle" ? gap : null;
      const acted = intent || gap;
      const tone = (kind) => (kind === "stale" ? "warn" : "error");
      const verb = (kind) => (kind === "stale" ? t("kernelUpdate") : t("kernelInstall"));
      if (phase === "installed") return { phase: "installed", tone: tone(acted), text: kernelInstalledText(takeover, t, acted), label: null };
      // While it fetches the sentence stops telling the reader to click: advice that is
      // one click out of date is worse than no advice.
      if (phase === "installing") return { phase: "installing", tone: tone(acted), text: t("kernelInstalling"), label: t("coreDownloading"), busy: true };
      if (phase === "failed" && gap) return { phase: "failed", tone: tone(gap), text: note, label: verb(gap), wrap: true };
      if (idle) return { phase: idle, tone: tone(idle), text: kernelLine(idle, kernel, t), label: verb(idle) };
      return null;
    }

    /**
     * The row's two severities, in the platform's own tokens.
     *
     * The amber is `state-warn-primary`: a `state-warning-primary` does not exist in
     * the shipped theme, so it resolves to nothing and the row silently loses its
     * colour (measured in a real GUI: #f59e0b after the fix, label white before).
     */
    const TONE_COLOR = {
      error: "var(--dsw-alias-state-error-primary)",
      warn: "var(--dsw-alias-state-warn-primary)",
    };

    /** The row as a row. Pure: given a view it renders, or returns null. */
    function KernelBannerView(props) {
      const view = props.view;
      if (!view) return null;
      const tint = TONE_COLOR[view.tone] || TONE_COLOR.error;
      // The installed line has nothing to act on, so it is a plain notice like the
      // three in the input dock (I61) and its body puts it away. A line with a button
      // keeps its two exits (R26): a body that closed it would sit right beside the
      // button that means something else.
      const action = view.label === null ? null : h("button", {
        type: "button",
        disabled: view.busy === true,
        onClick: props.onAction,
        style: Object.assign({}, n.action, view.busy ? n.actionBusy : null),
      }, view.label);
      return NoticeRow({
        tint,
        iconStyle: n.alertIcon,
        text: view.text,
        textStyle: Object.assign({}, n.text, view.wrap ? n.textTall : null),
        textTitle: view.text,
        style: Object.assign({}, n.root, n.alert, { borderColor: tint }, view.wrap ? n.alertTall : null),
        attrs: { "data-adgc-kernel": view.phase },
        row: props.row,
        action,
        closeLabel: props.dismissLabel,
        onClose: props.onClose,
      });
    }

    /**
     * The dock entry.
     *
     * It asks the update service what is installed, and keeps asking every 30s until
     * the row has nothing left to say: a kernel fetched from the settings page, or
     * one dropped into the package's bin, must retire this line without a reload -
     * and a kernel refreshed behind the plugin's back must retire the amber one too.
     * In both states the question is cheap: a probe starts a process only for a path
     * that has a file (a missing install has none), and the answer for a file is
     * remembered by path + size + mtime (I44), so the poll re-reads at most the state
     * the first question already paid for.
     */
    function KernelDock(props) {
      const t = typeof props.t === "function" ? props.t : ((key) => key);
      const handle = props.updateRemote;
      const [remote, setRemote] = React.useState(() => (handle && typeof handle.get === "function" ? handle.get() : undefined));
      const [kernel, setKernel] = React.useState(null);
      // idle -> installing -> installed (says so, then closes itself) | failed (the
      // button comes back). "closed" is the user's own exit and survives the poll.
      const [phase, setPhase] = React.useState("idle");
      const [note, setNote] = React.useState("");
      // What the service said about the file it just wrote: "downloaded" is not
      // "running" unless it took over (R25).
      const [takeover, setTakeover] = React.useState(null);
      // The gap the click was made on. A row that is installing, done or failed
      // speaks about that click, not about what the poll sees mid-flight: the kernel
      // file may land (and read as current) before downloadCore answers, and
      // 「更新」 must not turn into 「安装」 under the reader's cursor.
      const [intent, setIntent] = React.useState(null);
      const gap = kernelGap({ kernel });
      // A download that lost to another copy leaves the same old kernel running: that
      // row keeps its explanation and keeps watching instead of closing on the timer.
      const stuck = phase === "installed" && takeover !== null && takeover.takeover === false;

      React.useEffect(() => {
        if (!handle || typeof handle.subscribe !== "function") return undefined;
        setRemote(handle.get());
        return handle.subscribe(() => setRemote(handle.get()));
      }, [handle]);

      // A row that could not hand over ("downloaded, but <path> still wins") is still
      // watching: it must retire on its own once the kernel that really runs is
      // current, so it keeps asking like any other broken state.
      const watching = phase !== "closed" && (phase !== "installed" || stuck);
      useRemotePoll({
        read: remote && typeof remote.status === "function" ? () => remote.status() : null,
        onTable: (answer) => {
          if (!answer || !answer.ok) return;
          const next = answer.value && answer.value.kernel;
          setKernel(next);
          // Someone else installed or refreshed one: an error on screen is no longer
          // true, and a "nothing was replaced" row has nothing left to explain.
          if (!kernelGap({ kernel: next })) setPhase((prev) => (prev === "failed" || prev === "installed" ? "idle" : prev));
        },
        everyMs: KERNEL_POLL_MS,
        // The mount read always runs: it is what decides whether this row has a gap
        // worth watching. The 30-second ticks skip while the page is hidden. Only while
        // it is broken: a page whose kernel is fine must not keep a timer alive for a
        // line nobody can see.
        times: gap || phase === "failed" ? Infinity : 1,
        mountReadAlways: true,
        enabled: watching,
        deps: [remote, phase, gap],
      });

      React.useEffect(() => {
        // Six seconds is for a swap that happened. A download that did not take over
        // leaves the same old kernel running, so its explanation stays until the user
        // closes it or the kernel catches up - disappearing would hide the one thing
        // worth knowing.
        if (phase !== "installed" || stuck) return undefined;
        const id = setTimeout(() => setPhase("closed"), KERNEL_DONE_MS);
        return () => clearTimeout(id);
      }, [phase, stuck]);

      const fetchKernel = async () => {
        if (!remote || phase === "installing") return;
        setIntent(gap);
        setPhase("installing");
        setNote("");
        let answer = null;
        try { answer = await remote.downloadCore(); } catch (error) { answer = { ok: false, error }; }
        // Two shapes fail: the call itself ({ok:false, reason, message}) and the
        // service's own answer nested in .value. Both carry the reason, so both must
        // reach the row - a transport failure printed as a generic message is the
        // one that leaves someone with no next step.
        const answered = Boolean(answer && answer.ok === true);
        const value = answered ? answer.value : null;
        if (!answered || (value && value.ok === false)) {
          setNote(kernelInstallFailure(answered ? value || {} : answer || {}, t));
          // Closed is the user's final word: the answer lands later and must not
          // reopen a line they already put away.
          setPhase((prev) => (prev === "closed" ? prev : "failed"));
          return;
        }
        setTakeover(value);
        setPhase((prev) => (prev === "closed" ? prev : "installed"));
      };

      // Closing is the user's own exit in every state; the installed line has no
      // button, so its body means the same thing as its cross (I61).
      const closeRow = () => setPhase("closed");
      const row = useRowDismiss(closeRow);
      const view = kernelBannerView({ phase, gap, intent, kernel, takeover, note }, t);
      if (!view) return null;
      return h(KernelBannerView, {
        view,
        onAction: fetchKernel,
        onClose: closeRow,
        dismissLabel: t("newsDismiss"),
        row,
      });
    }

    // -------------------------------------------------------- the strip's room
    // The statistics row under the composer is one line that never wraps, and
    // the host shares it: two readings and a context ring sit there with 折 x
    // 裁 y 压 z, 12px apart. The row shrinks to fit and keeps everyone at their
    // natural width until their sum passes the page, and then it is the host's
    // own numbers that give way first - they are the ones allowed to ellipsize.
    // On a 390px phone the shipped row read "2 轮…" and "10M …" beside a fully
    // drawn strip: our numbers were eating theirs.
    // Measured on a 1666px page ("折 1 裁 113 压 167.1k"): 113px strip + 154px
    // and 171px host readings + 61px context ring + three 12px gaps = 535px of
    // row, and the composer keeps 16px of clearance on each side - 567px of page
    // holds it all. Longer counters (折 101 裁 232 压 1.2M) reach ~600px, so 640
    // leaves room for them to grow. Under it the strip is not rendered at all:
    // a reading that eats the host's readings is not worth having.
    const STATS_MIN_PAGE_WIDTH = 640;

    /** Whether the page is wide enough for the strip beside the host's readings. */
    function statsRowFits(width) {
      const page = Number(width);
      // Nothing to ask (a Host without a window, a test): render, never hide by guess.
      if (!Number.isFinite(page) || page <= 0) return true;
      return page >= STATS_MIN_PAGE_WIDTH;
    }

    /** The page's inner width, or 0 when this Host has no window to measure. */
    function pageWidth() {
      if (typeof window === "undefined") return 0;
      const size = Number(window.innerWidth);
      return Number.isFinite(size) && size > 0 ? size : 0;
    }

    // ------------------------------------------------- the skill ledger's panel
    // The strip's door: one floating card listing every skill this Session's folds
    // have taken away, with a checkbox per row. The rows and their state words come
    // from the same judgement the step uses (skill-reinject's plan), so a box that is
    // ticked means exactly "the next fold after this one will put it back".

    const SKILL_MUTE_WIDTH = 362;
    const SKILL_MUTE_EDGE = 8;
    const SKILL_MUTE_GAP = 8;
    // Past a dozen rows the panel scrolls instead of growing, and a filter earns its
    // line: a column of names is what a person scans, and 60 names is not a column.
    const SKILL_MUTE_FILTER_FROM = 12;

    /** The plan out of Remote's {ok, value} envelope; a failure is null, never a guess. */
    function mutePlanOf(answer) {
      if (!answer || answer.ok !== true) return null;
      const value = answer.value;
      return value && typeof value === "object" && Array.isArray(value.rows) ? value : null;
    }

    /** The short word a row carries: what the next step does with this skill. */
    function skillMuteStateLabel(state, t) {
      if (state === "blocked") return t("skillMuteBlocked");
      if (state === "already") return t("skillMuteAlready");
      if (state === "pending") return t("skillMutePending");
      return t("skillMuteSkipped");
    }

    /** The rows a query leaves: a case-insensitive substring of the name, order kept. */
    function skillMuteRows(rows, query) {
      const list = Array.isArray(rows) ? rows : [];
      const needle = String(query == null ? "" : query).trim().toLowerCase();
      if (!needle) return list;
      return list.filter((row) => String(row.name).toLowerCase().indexOf(needle) >= 0);
    }

    /**
     * Where the panel goes: above the strip, clamped inside the viewport.
     *
     * 'fixed' is not a style preference. The composer clips its own overflow, so a
     * panel positioned inside it loses its first row; the rect is the trigger's own
     * box, and the panel grows upward from it - at the bottom of the page there is no
     * room below. 'height' is 0 on the first paint (nothing measured yet), which puts
     * the card just above the strip until its own height is known.
     */
    function skillMuteSpot(rect, height, width) {
      const box = rect || {};
      const page = Number(width) > 0 ? Number(width) : 0;
      const tall = Number(height) > 0 ? Number(height) : 0;
      const wantLeft = (Number(box.left) || 0) - SKILL_MUTE_EDGE;
      const left = page > 0
        ? Math.max(SKILL_MUTE_EDGE, Math.min(wantLeft, page - SKILL_MUTE_WIDTH - SKILL_MUTE_EDGE))
        : Math.max(SKILL_MUTE_EDGE, wantLeft);
      return { left, top: Math.max(SKILL_MUTE_EDGE, (Number(box.top) || 0) - tall - SKILL_MUTE_GAP) };
    }

    /**
     * The dock entry under the composer card: 折 x 裁 y 压 z for this Session.
     *
     * It reads the ledger once on mount (a plugin reloaded mid-conversation shows
     * the archive's counters before the Session has seen a turn), then follows a
     * run once a second like the banner, so a fold or a trim lands in the strip
     * inside the step that caused it.
     *
     * The strip is also the skill ledger's only door, so it is there before there
     * is any reading: with nothing folded or trimmed yet the control is the bare
     * caret alone - same button, same panel. No room for it -> nothing rendered
     * (see STATS_MIN_PAGE_WIDTH), and no Session -> nothing to open it for.
     *
     * The words stay, the click opens the panel. One read when it opens, one write
     * per checkbox, and the panel repaints from what the write answered - no
     * polling, no second source of truth.
     */
    function SessionStatsDock(props) {
      const t = typeof props.t === "function" ? props.t : ((key) => key);
      const sessionId = typeof props.sessionId === "string" ? props.sessionId : "";
      const latest = typeof props.latest === "function" ? props.latest : null;
      const planRead = typeof props.plan === "function" ? props.plan : null;
      const writeMute = typeof props.mute === "function" ? props.mute : null;
      const resetMutes = typeof props.clear === "function" ? props.clear : null;
      const writeDrop = typeof props.drop === "function" ? props.drop : null;
      const writeUndo = typeof props.undrop === "function" ? props.undrop : null;
      const running = typeof props.useSession === "function" ? props.useSession(selectRunning) : false;
      const [record, setRecord] = React.useState(null);
      const [open, setOpen] = React.useState(false);
      const [ledger, setLedger] = React.useState(null);
      const [query, setQuery] = React.useState("");
      const [spot, setSpot] = React.useState(null);
      const [hover, setHover] = React.useState(false);
      // A write that answered nothing is not a quiet "no change": say so, or the box
      // bounces back with no explanation and the control looks broken again.
      const [writeFailed, setWriteFailed] = React.useState(false);
      const [undoDrop, setUndoDrop] = React.useState(null);
      const [dropHover, setDropHover] = React.useState(null);
      const trigger = React.useRef(null);
      const card = React.useRef(null);
      // The Session this paint belongs to, updated every render: a plan answer that
      // started under another Session must not be painted over the one on screen.
      const currentSession = React.useRef(sessionId);
      currentSession.current = sessionId;
      // Monotonic ticket for writes: a slower earlier write (or one from before the
      // panel closed / session switched) never overwrites a newer answer.
      const writeSeq = React.useRef(0);
      // Whether this page can hold the strip at all. A phone rotated, a window
      // dragged or a sidebar folded changes that without this Session changing,
      // so it is re-decided on every viewport change, not once at mount.
      const [fits, setFits] = React.useState(() => statsRowFits(pageWidth()));
      React.useEffect(() => {
        if (typeof window === "undefined" || typeof window.addEventListener !== "function") return undefined;
        const read = () => {
          const next = statsRowFits(pageWidth());
          setFits(next);
          // The strip is the panel's only door, so a page too narrow for the strip is
          // a page with no panel: close it here rather than leave it floating with no
          // door back to it.
          if (!next) setOpen(false);
        };
        window.addEventListener("resize", read);
        return () => { window.removeEventListener("resize", read); };
      }, []);
      // A switched-to Session never inherits the previous one's counters, its ledger,
      // or a panel left open over it.
      React.useEffect(() => { writeSeq.current += 1; setRecord(null); setLedger(null); setOpen(false); setQuery(""); setUndoDrop(null); }, [sessionId]);
      // Undo lives only while this panel stays open on this Session.
      React.useEffect(() => { if (!open) { writeSeq.current += 1; setUndoDrop(null); setDropHover(null); } }, [open]);
      useRemotePoll({
        read: latest,
        onTable: (table) => setRecord(statsOf(table, sessionId)),
        everyMs: 1000,
        // Not running: this poll plus one more, then stop. A fold or trim that landed
        // in the last step still reaches the strip.
        times: running ? Infinity : 2,
        enabled: Boolean(sessionId),
        deps: [latest, sessionId, running],
      });
      // One read per open, not a poll: the panel is a snapshot of the ledger plus the
      // decision the next step will make, and both move only when this Session moves.
      const readPlan = async () => {
        if (!planRead) return;
        const want = sessionId;
        let answer = null;
        try { answer = await planRead(want); } catch (error) { answer = null; }
        // A late answer belongs here only while this Session is still the one on screen;
        // otherwise it would paint the previous Session's names over the current one.
        if (currentSession.current !== want) return;
        // No answer at all (the Remote refused or threw) is not "an empty ledger": it
        // must say it could not read, never leave a titled shell with no words in it.
        // A list already on screen stays, so a failed re-read never erases it.
        if (answer) setLedger(answer);
        else setLedger((was) => was || { session: want, enabled: false, cap: 0, muted: 0, rows: [], unknown: true });
      };
      // Above the strip, or pinned to the viewport edge when the strip is low. The
      // height is only known after the card is laid out, so this runs again whenever
      // what the card holds changes.
      React.useEffect(() => {
        if (!open) return undefined;
        const place = () => {
          const node = trigger.current;
          if (!node || typeof node.getBoundingClientRect !== "function") return;
          const next = skillMuteSpot(node.getBoundingClientRect(), card.current ? card.current.offsetHeight : 0, pageWidth());
          setSpot((was) => (was && was.left === next.left && was.top === next.top ? was : next));
        };
        place();
        if (typeof window === "undefined" || typeof window.addEventListener !== "function") return undefined;
        window.addEventListener("resize", place);
        return () => { window.removeEventListener("resize", place); };
      }, [open, ledger, query]);
      // Escape and a click outside close it, and the strip takes the focus back: the
      // panel is a detour, and wherever it was opened from is where the reader was.
      React.useEffect(() => {
        if (!open) return undefined;
        if (typeof document === "undefined" || typeof document.addEventListener !== "function") return undefined;
        const back = () => {
          const node = trigger.current;
          if (node && typeof node.focus === "function") node.focus();
        };
        const close = () => { setOpen(false); back(); };
        const onKey = (event) => { if (event && event.key === "Escape") close(); };
        const onDown = (event) => {
          const target = event && event.target;
          const inside = (node) => Boolean(node && target && typeof node.contains === "function" && node.contains(target));
          if (inside(card.current) || inside(trigger.current)) return;
          // Same exit as Escape: close and hand the focus back to the strip.
          close();
        };
        document.addEventListener("keydown", onKey);
        document.addEventListener("mousedown", onDown);
        return () => { document.removeEventListener("keydown", onKey); document.removeEventListener("mousedown", onDown); };
      }, [open]);
      const openPanel = () => {
        // Drop the last list before reading, so a reopened panel does not flash the old
        // names for a frame while the fresh plan is on its way.
        setLedger(null);
        setWriteFailed(false);
        setUndoDrop(null);
        setOpen(true);
        setQuery("");
        readPlan();
      };
      // `muted` is the store's word, not the checkbox's: a ticked box means "still
      // re-injected", so it is `muted = !checked`. Passing the checkbox value straight
      // through once sent false for an untick - "stop muting" to a skill that was never
      // muted - which changed nothing and read as a dead control.
      const toggleRow = async (name, muted) => {
        if (!writeMute) return;
        const want = sessionId;
        const token = (writeSeq.current += 1);
        let answer = null;
        try { answer = await writeMute(want, name, muted === true); } catch (error) { answer = null; }
        // The write answers with the whole fresh plan: repaint from it, so a box on
        // screen can never disagree with what the store now holds. A late answer for a
        // Session the reader already left is discarded.
        if (token !== writeSeq.current || currentSession.current !== want) return;
        setWriteFailed(!answer);
        if (answer) setLedger(answer);
      };
      // Drop removes the row from the list only (the body's surface copy is untouched);
      // undo restores that one drop with the mute state it had before the click.
      const dropRow = async (name, wasMuted) => {
        if (!writeDrop) return;
        const want = sessionId;
        const token = (writeSeq.current += 1);
        let answer = null;
        try { answer = await writeDrop(want, name); } catch (error) { answer = null; }
        if (token !== writeSeq.current || currentSession.current !== want) return;
        setWriteFailed(!answer);
        if (answer) {
          setLedger(answer);
          // Offer undo only when the row really left the server's plan: never claim a removal it still shows.
          const stillThere = Array.isArray(answer.rows) && answer.rows.some((row) => row && row.name === name);
          setUndoDrop(answer.unknown || stillThere ? null : { name, wasMuted: wasMuted === true });
        }
      };
      const undoLastDrop = async () => {
        if (!undoDrop || !writeUndo) return;
        const want = sessionId;
        const token = (writeSeq.current += 1);
        const item = undoDrop;
        let answer = null;
        try { answer = await writeUndo(want, item.name, item.wasMuted === true); } catch (error) { answer = null; }
        if (token !== writeSeq.current || currentSession.current !== want) return;
        const landed = Boolean(answer && !answer.unknown);
        setWriteFailed(!landed);
        // A failed or unreachable undo leaves the server state unconfirmed, so both
        // the old list and its offer stay; only a landed undo spends the offer.
        if (landed) { setLedger(answer); setUndoDrop(null); }
      };
      const restoreAll = async () => {
        if (!resetMutes) return;
        const want = sessionId;
        const token = (writeSeq.current += 1);
        let answer = null;
        try { answer = await resetMutes(want); } catch (error) { answer = null; }
        if (token !== writeSeq.current || currentSession.current !== want) return;
        setWriteFailed(!answer);
        if (answer) setLedger(answer);
      };
      const rows = ledger ? ledger.rows : [];
      const shown = skillMuteRows(rows, query);
      const mutedCount = Number(ledger && ledger.muted) || 0;
      const filtering = rows.length > SKILL_MUTE_FILTER_FROM;
      const unknown = Boolean(ledger && ledger.unknown === true);
      // A ledger marked unreachable must not be painted as "the switch is off" or "nothing
      // folded". `unknown` carries that distinction from the service's empty plan.
      const view = statsLine(record, t);
      // The strip is the panel's only door, so it stays whenever the page has
      // room for it. With nothing yet to say it is the bare caret alone.
      const stripText = view ? view.text + " ▾" : "▾";
      const card0 = !open ? null : h("div", {
        ref: card,
        role: "dialog",
        "aria-label": t("skillMuteTitle"),
        "data-adgc-skill-mute": "",
        // Laid out but invisible for the first measurement: the card's own height is
        // only known after it exists, and it is what says whether it fits above the
        // strip. A flash at the corner would be worse than one hidden frame.
        style: spot
          ? Object.assign({}, n.mutePanel, { left: spot.left + "px", top: spot.top + "px" })
          : Object.assign({}, n.mutePanel, { left: "0px", top: "0px", visibility: "hidden" }),
      },
        h("div", { style: n.muteHead },
          h("span", {}, t("skillMuteTitle")),
          // The head count is a claim about a real list, so an unreachable ledger shows none.
          ledger && !unknown ? h("small", { style: n.muteCount }, t("skillMuteCount").replace("{n}", String(rows.length))) : null),
        // The strip shows only 折/裁/压; the detail it once put on hover (folds saved,
        // trims saved, cut segments) gets its home back as a small secondary subtitle.
        view ? h("div", { style: n.muteSubtitle }, view.title) : null,
        filtering ? h("div", { style: n.muteFilter },
          h("input", {
            type: "search",
            value: query,
            spellCheck: false,
            autoComplete: "off",
            style: n.muteInput,
            placeholder: t("skillMuteFilter"),
            "aria-label": t("skillMuteFilter"),
            onChange: (event) => setQuery(event && event.target ? event.target.value : ""),
          })) : null,
        // No answer yet (or the read failed): say nothing rather than "nothing folded
        // away", which would be a claim the panel cannot make. The old list stays up
        // through a failed write too, so a mute that did not land is never drawn as if
        // it had. A ledger marked unreachable says so in one neutral line instead of the
        // empty line, and never pretends the switch is off or that nothing was folded.
        !ledger ? null : unknown
          ? h("div", { style: n.muteEmptyText }, t("skillMuteUnknown"))
          : h("div", { style: n.muteList },
          shown.length === 0
            ? h("div", { style: n.muteEmptyText }, rows.length === 0 ? t("skillMuteEmpty") : t("skillMuteNoMatch"))
            : shown.map((row) => h("div", {
                key: row.name,
                style: n.muteRow,
                onClick: (event) => {
                  const target = event && event.target;
                  if (target && target.tagName === "INPUT") return;
                  toggleRow(row.name, row.state !== "blocked");
                },
              },
              h("input", {
                type: "checkbox",
                checked: row.state !== "blocked",
                style: n.muteCheck,
                "aria-label": row.name,
                onClick: (event) => { if (event && typeof event.stopPropagation === "function") event.stopPropagation(); },
                onChange: (event) => toggleRow(row.name, !Boolean(event && event.target && event.target.checked)),
              }),
              h("span", { style: n.muteName, title: row.name }, row.name),
              h("span", { style: n.muteSrc }, row.category === "user" ? t("skillMuteUser") : t("skillMuteModel")),
              h("span", {
                style: Object.assign({}, n.muteState, row.state === "blocked"
                  ? { color: "var(--dsw-alias-state-warn-primary)" }
                  : row.state === "already" ? { color: "var(--dsw-alias-state-success-primary)" } : {}),
              }, skillMuteStateLabel(row.state, t)),
              h("button", {
                type: "button",
                style: Object.assign({}, n.muteDrop, dropHover === row.name ? { color: "var(--dsw-alias-label-primary)" } : {}),
                title: t("skillMuteDrop").replace("{name}", row.name),
                "aria-label": t("skillMuteDrop").replace("{name}", row.name),
                "data-adgc-skill-drop": row.name,
                onMouseEnter: () => setDropHover(row.name),
                onMouseLeave: () => setDropHover((was) => (was === row.name ? null : was)),
                onClick: (event) => {
                  if (event && typeof event.stopPropagation === "function") event.stopPropagation();
                  if (event && typeof event.preventDefault === "function") event.preventDefault();
                  dropRow(row.name, row.state === "blocked");
                },
              }, "×")))),
        // The footer is all claims about a real list (counts, note, the settings switch-off
        // line); an unreachable ledger backs none of them, so it is omitted.
        !ledger || unknown ? null : h("div", { style: n.muteFoot },
          writeFailed ? h("span", { style: { color: "var(--dsw-alias-state-warn-primary)" } }, t("skillMuteWriteFailed"), h("br", null)) : null,
          undoDrop && writeUndo ? h("span", {},
            t("skillMuteDropped").replace("{name}", undoDrop.name), " · ",
            h("button", { type: "button", style: n.muteReset, onClick: undoLastDrop }, t("skillMuteUndo")),
            h("br", null)) : null,
          mutedCount > 0
            ? h("span", {}, t("skillMuteMuted").replace("{n}", String(mutedCount)), " · ",
              h("button", { type: "button", style: n.muteReset, onClick: restoreAll }, t("skillMuteReset")))
            : h("span", {}, t("skillMuteNone")),
          h("br", null),
          h("span", {}, t("skillMuteNote")),
          ledger && ledger.enabled === false ? h("span", {}, h("br", null), t("skillMuteOff")) : null));
      // Nowhere to say it, or no Session to open it for. The panel goes with the
      // strip: this Session's ledger has no other door.
      if (!sessionId || !fits) return null;
      const strip = h("span", {
        ref: trigger,
        "data-adgc-stats": "",
        role: "button",
        tabIndex: 0,
        "aria-haspopup": "dialog",
        "aria-expanded": open ? "true" : "false",
        // The hover title says what the click does; the panel itself carries the
        // numbers a reader came for. A bare caret has no words to name it, so the
        // same sentence is its accessible name until the words are there.
        title: t("skillMuteStrip"),
        "aria-label": view ? undefined : t("skillMuteStrip"),
        style: Object.assign({}, n.stat, n.muteTrigger, open ? n.muteTriggerOpen : hover ? { background: ROW_HOVER_BG } : {}),
        onMouseEnter: () => setHover(true),
        onMouseLeave: () => setHover(false),
        onClick: (event) => {
          const target = event && event.target;
          // A click that came out of the card is the card's (a checkbox, the reset,
          // the filter) and must not also close the thing it lives in.
          if (card.current && target && typeof card.current.contains === "function" && card.current.contains(target)) return;
          if (open) setOpen(false);
          else openPanel();
        },
        onKeyDown: (event) => {
          if (!event || (event.key !== "Enter" && event.key !== " " && event.key !== "Spacebar")) return;
          // Only the strip itself: a keypress inside the card belongs to the input
          // or the box that has the focus.
          if (trigger.current && event.target && event.target !== trigger.current) return;
          if (event.preventDefault) event.preventDefault();
          if (open) setOpen(false);
          else openPanel();
        },
      }, stripText);
      // The panel is a sibling of the strip, never its child: a role=dialog inside a
      // role=button is invalid ARIA. In the browser it is portalled to document.body
      // so no ancestor's containment, overflow or transform can clip it or turn its
      // "fixed" into a box-relative offset that stretches the page. Where there is no
      // DOM (the Node tests) it stays a plain sibling under a display:contents wrapper,
      // which keeps the flex row's layout as if the two were direct children.
      if (!card0) return strip;
      const canPortal = Boolean(
        ReactDOM && typeof ReactDOM.createPortal === "function"
        && typeof document !== "undefined" && document && document.body);
      const panel = canPortal ? ReactDOM.createPortal(card0, document.body) : card0;
      return h("span", { style: { display: "contents" } }, strip, panel);
    }
    /** The adgcIdle table, unwrapped from Remote's {ok, value} envelope. */
    function idleTableOf(answer) {
      if (!answer || answer.ok !== true) return null;
      const value = answer.value;
      return value && typeof value === "object" && value.sessions ? value : null;
    }

    /** This Session's live warning, ignoring a dismissed one. */
    function idleWarningOf(table, sessionId) {
      const record = table && table.sessions ? table.sessions[sessionId] : null;
      return record && record.dismissed !== true ? record : null;
    }

    /** The one sentence and the numbers behind it, as data. */
    function idleWarningView(record, t) {
      if (!record || record.dismissed === true) return null;
      const n = (value) => (value === null || value === undefined ? "n/a" : String(value));
      return {
        text: t("idleWarning"),
        title: t("idleWarningDetail").replace("{actual}", n(record.actual)).replace("{expected}", n(record.expected)).replace("{mean}", n(record.mean5)),
      };
    }

    /**
     * The idle-preheat cache warning, in the input dock and only for its Session.
     * It never expires: only a click dismisses it - the row's body or its ×, both
     * durable, through adgcIdle.dismiss (I61).
     */
    function IdleWarningDock(props) {
      const t = typeof props.t === "function" ? props.t : ((key) => key);
      const sessionId = typeof props.sessionId === "string" ? props.sessionId : "";
      const latest = typeof props.latest === "function" ? props.latest : null;
      const dismiss = typeof props.dismiss === "function" ? props.dismiss : null;
      const running = typeof props.useSession === "function" ? props.useSession(selectRunning) : false;
      const [record, setRecord] = React.useState(null);
      React.useEffect(() => { setRecord(null); }, [sessionId]);
      useRemotePoll({
        read: latest,
        onTable: (table) => setRecord(idleWarningOf(table, sessionId)),
        everyMs: 1000,
        times: running ? Infinity : 2,
        enabled: Boolean(sessionId),
        deps: [latest, sessionId, running],
      });
      const dismissClick = async () => { try { if (dismiss && await dismiss(sessionId)) setRecord(null); } catch (error) { void error; } };
      // The body is the target, not only the cross (I61): both call the one handler,
      // so a click anywhere writes the one dismissal the store knows about.
      const row = useRowDismiss(dismissClick);
      const view = idleWarningView(record, t);
      if (!view) return null;
      return NoticeRow({
        tint: "var(--dsw-alias-state-warn-primary)",
        iconStyle: n.icon,
        text: view.text,
        title: view.title,
        style: Object.assign({}, n.root, { borderLeftColor: "var(--dsw-alias-state-warn-primary)" }),
        attrs: { "data-adgc-idle-warning": "" },
        row,
        closeLabel: t("idleWarningDismiss"),
        onClose: row.close || dismissClick,
      });
    }

    function apply(ctx) {
      const t = ctx.locale.bind(NS);
      // What this page could wire. The browser is the only place these names are
      // visible, so the health check's client half is computed here and handed to
      // the Host on a re-check; nothing is reported back to the conversation.
      const seams = { seats: {}, seatErrors: {}, remotes: {}, mount: false, mountError: "", configForms: false, locale: false };
      const findings = () => ({
        v: 1,
        seats: seams.seats,
        seatErrors: seams.seatErrors,
        remotes: seams.remotes,
        mount: seams.mount,
        mountError: seams.mountError,
        configForms: seams.configForms,
        locale: seams.locale,
      });
      // One seat = one slot registration. The owner calls this when the slot exists,
      // so a seat that never ran is a slot the Host no longer offers.
      const track = (seat, run) => () => {
        try {
          const dispose = run();
          seams.seats[seat] = true;
          delete seams.seatErrors[seat];
          return dispose;
        } catch (error) {
          seams.seatErrors[seat] = (error && error.message) || String(error);
          throw error;
        }
      };
      ctx.effect(() => {
        try {
          const dispose = ctx.locale.register(NS, { zh, en });
          seams.locale = true;
          return dispose;
        } catch (error) {
          seams.locale = false;
          throw error;
        }
      }, "dsh-adg-compact: dictionaries");
      // A Remote namespace is mounted by this plugin's own apply; the guarded
      // proxy cannot be read before it is injected. One seat per row of the
      // REMOTE_SEATS table: every surface follows the same handle shape, and a
      // namespace the Host cannot serve never holds its peers back.
      const seats = Object.fromEntries(Object.keys(REMOTE_SEATS).map((name) => [name, createRemoteSeat(name)]));
      ctx.effect(() => {
        let disposed = false;
        let teardown;
        const mount = async () => {
          if (!ctx.remote || typeof ctx.remote.$mount !== "function") {
            seams.mountError = "ctx.remote.$mount: absent";
            return;
          }
          const unmount = await ctx.remote.$mount(REMOTE_CONTRIBUTION);
          seams.mount = true;
          seams.mountError = "";
          if (disposed) { unmount(); return; }
          if (typeof ctx.inject !== "function") {
            seams.mountError = "ctx.inject: absent";
            return;
          }
          // One inject per namespace: the seat table also drives the inject list,
          // so no namespace can be forgotten and the health report records exactly
          // what resolved.
          const follows = Object.keys(REMOTE_SEATS).map((name) => ctx.inject(["remote." + name], (scope) => {
            seats[name].attach(scope.remote[name]);
            seams.remotes[name] = true;
            return () => { seats[name].attach(undefined); seams.remotes[name] = false; };
          }));
          teardown = () => {
            for (const follow of follows) {
              try { if (follow && typeof follow.dispose === "function") follow.dispose(); } catch (error) { void error; }
            }
            unmount();
          };
        };
        mount().catch((error) => {
          seams.mountError = (error && error.message) || String(error);
          console.error("dsh-adg-compact: remote mount failed", error);
        });
        return () => { disposed = true; if (typeof teardown === "function") teardown(); };
      }, "dsh-adg-compact: mount remotes");
      let cfg;
      try {
        cfg = ctx.configForms.get(NS);
      } catch (error) {
        cfg = undefined;
      }
      seams.configForms = Boolean(cfg) && typeof cfg === "object";
      // The plugin row in 内置插件: its title opens this form as a page.
      ctx.effect(
        () => ctx.slots.inject("plugins.row.config", track("plugins.row.config#" + NS + "#" + NS, () => ctx.slots.register({ name: "plugins.row.config", key: NS + "#" + NS, locale: NS, inject: () => ({ cfg, ctx, updateRemote: seats.adgcUpdate, skillsRemote: seats.adgcSkills }) }, ConfigCard))),
        "dsh-adg-compact: row config");
      ctx.effect(
        () => ctx.configForms.whileServed([NS], () => ctx.slots.inject("plugins.bundle.config", track("plugins.bundle.config#" + NS, () => ctx.slots.register({ name: "plugins.bundle.config", key: NS, locale: NS, inject: () => ({ cfg, ctx, updateRemote: seats.adgcUpdate, skillsRemote: seats.adgcSkills }) }, ConfigCard)))),
        "dsh-adg-compact: bundle config");
      // And its own entry in the settings sidebar, so it can be found without
      // knowing which bundle it arrived in.
      ctx.effect(
        () => ctx.slots.inject("settings.section", track("settings.section#" + NS, () => ctx.slots.register({ name: "settings.section", id: NS, order: 130, locale: NS, label: () => t("nav"), inject: () => ({ cfg, ctx, updateRemote: seats.adgcUpdate, cleanupRemote: seats.adgcCleanup, healthRemote: seats.adgcHealth, findings, skillsRemote: seats.adgcSkills }) }, (props) => h(SettingsPage, Object.assign({ t }, props))))),
        "dsh-adg-compact: settings section");
      ctx.effect(
        () => ctx.slots.inject("settings.section.icon", track("settings.section.icon#" + NS, () => ctx.slots.register({ name: "settings.section.icon", id: NS }, CompactIcon))),
        "dsh-adg-compact: settings icon");
      // The fold banner: full width, directly above the composer card. It renders
      // nothing until this Session has a fold to talk about.
      ctx.effect(
        () => ctx.slots.inject("conversation.input.dock", track("conversation.input.dock#adgc-fold", () => ctx.slots.register({ name: "conversation.input.dock", id: "adgc-fold", order: 10, locale: NS, inject: () => ({ latest: seats.adgcNews.latest }) }, FoldNewsDock))),
        "dsh-adg-compact: fold news dock");
      // And, in the same slot, the one line that says nothing here can work yet. It
      // sits above the fold banner (order 5): "no kernel" outranks "a fold is
      // running" - the second cannot happen while the first is true.
      ctx.effect(
        () => ctx.slots.inject("conversation.input.dock", track("conversation.input.dock#adgc-kernel", () => ctx.slots.register({ name: "conversation.input.dock", id: "adgc-kernel", order: 5, locale: NS, inject: () => ({ updateRemote: seats.adgcUpdate }) }, KernelDock))),
        "dsh-adg-compact: kernel dock");
      // The health row: between the kernel row and the fold banner, because it is a
      // narrower statement than "no kernel" (that one has its own row) and a louder
      // one than "a fold is running". It renders only when a core check is failed.
      ctx.effect(
        () => ctx.slots.inject("conversation.input.dock", track("conversation.input.dock#adgc-health", () => ctx.slots.register({ name: "conversation.input.dock", id: "adgc-health", order: 6, locale: NS, inject: () => ({ healthRemote: seats.adgcHealth }) }, HealthDock))),
        "dsh-adg-compact: health dock");
      // The idle-preheat cache warning: only this Session sees it, and a click on the
      // row or on its × hides it.
      ctx.effect(
        () => ctx.slots.inject("conversation.input.dock", track("conversation.input.dock#adgc-idle-warning", () => ctx.slots.register({ name: "conversation.input.dock", id: "adgc-idle-warning", order: 7, locale: NS, inject: () => ({ latest: seats.adgcIdle.latest, dismiss: seats.adgcIdle.dismiss }) }, IdleWarningDock))),
        "dsh-adg-compact: idle warning dock");
      // The session ledger in the composer's statistics row: after the usage pill
      // (order 1), before the context ring the bar appends after this list.
      ctx.effect(
        () => ctx.slots.inject("conversation.composer.dock", track("conversation.composer.dock#adgc-stats", () => ctx.slots.register({ name: "conversation.composer.dock", id: "adgc-stats", order: 2, locale: NS, inject: () => ({ latest: seats.adgcStats.latest, plan: seats.adgcSkillMute.plan, mute: seats.adgcSkillMute.mute, clear: seats.adgcSkillMute.clear, drop: seats.adgcSkillMute.drop, undrop: seats.adgcSkillMute.undrop }) }, SessionStatsDock))),
        "dsh-adg-compact: session stats dock");
    }

    // FIELDS is exported for the tests: the form and the schema must agree.
    return { NS, apply, inject, FIELDS, REMOTE_CONTRIBUTION, REMOTE_SEATS, createRemoteSeat, describeNews, cacheRate, fmtTokens, fmtSaved, newsTableOf, statsTableOf, statsOf, statsLine, statsRowFits, createNewsState, newsNext, FoldNewsView, FoldNewsDock, KernelBannerView, KernelDock, KERNEL_POLL_MS, KERNEL_DONE_MS, kernelGap, kernelLine, kernelBannerView, coreReasonText, kernelInstallFailure, kernelInstalledText, SessionStatsDock, mutePlanOf, skillMuteRows, skillMuteStateLabel, skillMuteSpot, SKILL_MUTE_WIDTH, CleanupCard, cleanupResultText, kernelView, shortPath, modelOptions, ModelField, filterRows, catalogSource, HealthCard, HealthDock, HealthAlertView, healthRows, healthAlert, healthAlertView, HEALTH_POLL_MS, rowClickLands, idleTableOf, idleWarningOf, idleWarningView, IdleWarningDock, SkillBlocklistField, splitBlocklistNames, skillBlockRows, orderBlockRows, skillSourceLabel, blocklistKey, blocklistBackspace, blocklistApply, blocklistImport, blocklistExport, blocklistShortcut, blocklistBandHits, BLOCKLIST_UNDO_MAX, useSkillCatalog };
  },
});
