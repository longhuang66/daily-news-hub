// News 空间：多源头条聚合 + 百度/头条双热榜 + 收藏。
// 所有外部数据在服务端抓取（来源无 CORS），单源失败降级并记录状态，
// 全部失败时保留旧数据，绝不编造新闻。标题/摘要只用来源原文。

import {
defineAction,
refreshData,
refreshStatus,
refreshStatusSchema,
z,
type ActionsModule,
type Ctx,
} from "@hatch/space-sdk";
import { asc, desc, eq, lt} from "drizzle-orm";
import type { BatchItem} from "drizzle-orm/batch";
import * as schema from "./schema";

const REFRESH_KEY = "news";
const STALE_MS = 90_000;
const KEEP_MS = 3 * 24 * 3600_000;

// 与你相关：按用户关注方向打标（AI 工具/AI 视频/自动化/自媒体/股票/免费福利），可按自己的兴趣改关键词，
// 只打标排序，不隐藏其他新闻；规则在页面内可见。
export const RELATED_KEYWORDS = [
"AI视频", "可灵", "即梦", "Seedance", "Claude", "智能体", "自动化",
"抖音", "免费额度", "限免", "免费", "学生福利", "Agent", "大模型",
"GPT", "OpenAI", "DeepSeek", "股票", "A股", "自媒体", "羊毛", "Muse",
];

const AI_WORDS = ["AI", "人工智能", "大模型", "智能体", "Agent", "GPT", "Claude", "OpenAI", "DeepSeek", "可灵", "即梦", "Seedance", "算力", "芯片", "机器人"];
const FINANCE_WORDS = ["股市", "A股", "央行", "降息", "加息", "汇率", "人民币", "港股", "美股", "纳斯达克", "道指", "标普", "债券", "期货", "油价", "金价", "上市公司", "财报", "IPO"];
const SOCIETY_WORDS = ["警方", "法院", "检察院", "事故", "地震", "火灾", "洪水", "台风", "救援", "通报", "判决", "被捕", "失踪", "伤亡"];

interface RawArticle {
title: string;
summary: string;
url: string;
source: string;
category: string;
publishedAt: number | null;
}

interface RawHot {
board: string;
rank: number;
title: string;
url: string;
heat: string | null;
tag: string | null;
}

interface SourceResult {
key: string;
name: string;
ok: boolean;
count: number;
latencyMs: number;
error: string | null;
articles: RawArticle[];
hot: RawHot[];
}

interface SourceDef {
key: string;
name: string;
kind: "rss" | "thepaper" | "cls" | "eastmoney" | "baiduHot" | "toutiaoHot";
url: string;
category: string;
// 来源把北京时间误标 GMT 时的修正小时数（实测 InfoQ 差 8 小时）
tzFixHours?: number;
}

const SOURCES: SourceDef[] = [
{ key: "thepaper", name: "澎湃新闻", kind: "thepaper", url: "https://cache.thepaper.cn/contentapi/wwwIndex/rightSidebar", category: "国内"},
{ key: "cls", name: "财联社电报", kind: "cls", url: "https://www.cls.cn/api/cache?app=CailianpressWeb&name=telegraph&os=web&sv=8.4.6", category: "财经"},
{ key: "eastmoney", name: "东方财富快讯", kind: "eastmoney", url: "https://np-listapi.eastmoney.com/comm/web/getFastNewsList?client=web&biz=web_724&fastColumn=102&sortEnd=&pageSize=30&req_trace=1", category: "财经"},
{ key: "qbitai", name: "量子位", kind: "rss", url: "https://www.qbitai.com/feed", category: "AI"},
{ key: "ithome", name: "IT之家", kind: "rss", url: "https://www.ithome.com/rss/", category: "科技"},
{ key: "sspai", name: "少数派", kind: "rss", url: "https://sspai.com/feed", category: "科技"},
{ key: "infoq", name: "InfoQ", kind: "rss", url: "https://www.infoq.cn/feed", category: "科技", tzFixHours: -8 },
{ key: "huxiu", name: "虎嗅", kind: "rss", url: "https://www.huxiu.com/rss/0.xml", category: "财经"},
{ key: "apprcn", name: "反斗限免", kind: "rss", url: "https://free.apprcn.com/feed", category: "科技"},
{ key: "bbc", name: "BBC中文", kind: "rss", url: "https://feeds.bbci.co.uk/zhongwen/simp/rss.xml", category: "国际"},
{ key: "dw", name: "德国之声中文", kind: "rss", url: "https://rss.dw.com/rdf/rss-chi-all", category: "国际"},
{ key: "ft", name: "FT中文网", kind: "rss", url: "https://www.ftchinese.com/rss/feed", category: "财经"},
{ key: "baidu", name: "百度热搜", kind: "baiduHot", url: "https://top.baidu.com/api/board?platform=wise&tab=realtime", category: "热榜"},
{ key: "toutiao", name: "头条热榜", kind: "toutiaoHot", url: "https://www.toutiao.com/hot-event/hot-board/?origin=toutiao_pc", category: "热榜"},
];

// 实测抓不到的榜单，如实标注，不假装有。
const UNAVAILABLE = [
{ key: "weibo", name: "微博热搜", error: "接口返回 403，暂抓不到"},
{ key: "zhihu", name: "知乎热榜", error: "接口返回 401，暂抓不到"},
{ key: "bilibili", name: "B站热门", error: "接口返回 403，暂抓不到"},
{ key: "douyin", name: "抖音热榜", error: "接口返回空，暂抓不到"},
];

function categorize(title: string, summary: string, fallback: string): string {
const text = title + summary.slice(0, 120);
if (AI_WORDS.some((w) => text.includes(w))) return "AI";
if (fallback!== "国际" && SOCIETY_WORDS.some((w) => title.includes(w))) return "社会";
if (fallback === "国内" && FINANCE_WORDS.some((w) => title.includes(w))) return "财经";
return fallback;
}

function relatedTerms(title: string, summary: string): string[] {
const text = title + summary.slice(0, 200);
return RELATED_KEYWORDS.filter((k) => text.includes(k));
}

// ---------- 高价值判定 ----------
// 高价值标准：与用户有关、影响未来走势与股票动荡、影响力必须很大、一旦发生就
// 改变未来数周到数月走势；同时抓机会窗口（政策红利/AI 免费额度/平台扶持/
// 选题风口/比赛学生福利/恐慌错杀观察）。门槛高、宁缺毋滥：规则打分 >=70
// 才入选，传闻/预期/普通财报/小产品更新/明星八卦/日常涨跌一律降权排除。
// 这是规则判断，不是确定性预测，不给买卖指令；事实仍以来源原文为准。
const HV_RULES_VERSION = "2026-12-29-v3";
const HV_THRESHOLD = 70;

type HvDomain = "policy" | "monetary" | "geopolitics" | "market" | "holding"
| "ai" | "chip" | "platform" | "industry" | "risk" | "opportunity";

interface HvPattern {
d: HvDomain; label: string; w: number; re: RegExp;
types?: string[]; horizon?: string; act?: string; oppOnly?: boolean;
}

const HV_DOMAIN_META: Record<HvDomain, {
label: string; horizon: string; chain: string; action: string; types: string[];
}> = {
policy: {
label: "政策监管", horizon: "长期格局", types: ["格局变化"],
chain: "国家级政策/监管转向会改变行业与资本市场的定价规则，未来数周到数月的资金流向和板块强弱都可能跟着变。",
action: "把受影响方向加进观察名单，盯后续细则落地和龙头股异动，先看清再行动。",
},
monetary: {
label: "货币财政", horizon: "中期趋势", types: ["格局变化"],
chain: "央行利率、汇率与财政动作直接改变资金成本和风险偏好，A股估值中枢、银行等金融持仓的定价都会被重新算一遍。",
action: "盯银行与权重股的反应，复核持仓仓位纪律，等市场用成交量确认方向。",
},
geopolitics: {
label: "地缘关税", horizon: "中期趋势", types: ["风险", "格局变化"],
chain: "地缘冲突、制裁与关税升级会冲击出口链、资源品价格和全球风险偏好，A股相关板块往往先于基本面剧烈波动。",
action: "盯出口链与油价等资源品价格，复核中国海油等持仓的敞口和避险需求。",
},
market: {
label: "A股系统性", horizon: "短期冲击", types: ["风险"],
chain: "指数级大波动或交易规则变化是系统性信号，说明资金在集体改主意，未来走势的节奏可能就此切换。",
action: "只观察：等指数止跌、量能和涨跌家数出现确认信号，不因恐慌或兴奋改计划。",
},
holding: {
label: "持仓重大事项", horizon: "中期趋势", types: ["风险"],
chain: "这是你持仓/进场名单里股票的重大事项，可能直接改变这只票的估值逻辑和你账本的净值走势。",
action: "打开股票空间核对这只票的仓位与纪律线，等公司公告把事实确认完整再决定。",
},
ai: {
label: "AI跃迁", horizon: "长期格局", types: ["机会", "格局变化"],
chain: "头部模型能力跃迁或定价/免费额度大变，会重排 AI 工具格局，也直接改变你做 AI 视频和自动化的成本与玩法。",
action: "尽快去官方渠道确认资格与额度，把账号和免费窗口先占上，再实测值不值得换工作流。",
},
chip: {
label: "芯片算力管制", horizon: "长期格局", types: ["风险", "格局变化"],
chain: "芯片与算力出口管制改变的是整个科技链的供给格局，国产替代、算力价格和相关板块估值都会被长期重估。",
action: "盯国产替代链与算力价格变化，把相关方向加进观察名单看资金是否持续流入。",
},
platform: {
label: "平台规则", horizon: "中期趋势", types: ["格局变化"],
chain: "抖音/X 等平台的规则、算法与分成变化直接决定自媒体的流量和收入，早期适应的人能吃到红利，晚的会被规则甩开。",
action: "这周内做一条相关内容实测新规则/新功能，抢早期流量，并记录数据变化。",
},
industry: {
label: "产业拐点", horizon: "长期格局", types: ["机会", "格局变化"],
chain: "产业从量变到质变的拐点（量产、出清、商业化）往往对应板块数月级别的趋势行情，提前看懂比追涨更重要。",
action: "把该产业龙头加进观察名单，盯订单、价格与资金流向是否互相印证。",
},
risk: {
label: "金融风险黑天鹅", horizon: "短期冲击", types: ["风险"],
chain: "金融机构风险或大型企业暴雷会通过信用链传导，历史上这类事件常引发数周的风险偏好收缩。",
action: "先核对持仓里有没有同链条敞口，盯监管处置口径，不接未经确认的传闻。",
},
opportunity: {
label: "机会窗口", horizon: "短期冲击", types: ["机会"],
chain: "这是对你特别有用、值得行动的机会窗口：窗口期有限，先占资格/名额的人成本最低，错过往往要花钱补。",
action: "核对资格与截止时间，符合条件就先占名额/领额度，再慢慢研究怎么用满。",
},
};

// 自选/持仓关注名单（示例）：换成你自己的自选股名称与代码，命中重大事项时单独标注
const HV_HOLDINGS = [
  "贵州茅台", "600519", "平安银行", "000001",
];
const HV_HOLDING_MAJOR = /(停牌|退市|重大资产重组|资产重组|并购|收购|被立案|立案调查|监管处罚|被调查|高管被查|控股股东变更|实控人变更|实际控制人变更|债务违约|财务造假|审计.*非标|特别分红|回购注销|大比例回购|业绩预告|净利润.*(暴跌|腰斩|亏损|大增|翻倍)|扭亏|预亏|预增|涨停|跌停|暴涨|暴跌|停产|爆炸|火灾)/;
const HV_HOLDING_POSITIVE = /(重大资产重组|资产重组|并购|收购|特别分红|回购注销|大比例回购|扭亏|预增|净利润.*(大增|翻倍)|涨停|暴涨)/;

const HV_PATTERNS: HvPattern[] = [
// 政策监管转向
{ d: "policy", label: "中央级经济会议定调", w: 88, re: /(中央经济工作会议|政治局会议[^。]{0,16}经济|中央金融工作会议)/ },
{ d: "policy", label: "国务院出台重大政策", w: 82, re: /国务院[^。]{0,14}(印发|出台|发布)[^。]{0,30}(经济|资本市场|房地产|消费|科技|产业|金融|就业|人工智能)/ },
{ d: "policy", label: "证监会规则大变", w: 84, re: /证监会[^。]{0,20}(新规|修订|改革|暂停|恢复|放宽|收紧|措施|意见)/ },
{ d: "policy", label: "IPO节奏转向", w: 86, re: /(IPO|新股发行)[^。]{0,12}(暂停|重启|收紧|放开|提速|放缓)/ },
{ d: "policy", label: "印花税调整", w: 88, re: /印花税[^。]{0,10}(下调|上调|减半|免征|调整)/, types: ["机会", "格局变化"] },
{ d: "policy", label: "国家队/平准基金入市", w: 90, re: /(平准基金|国家队[^。]{0,10}(入市|增持|出手)|中央汇金[^。]{0,10}增持|社保基金[^。]{0,10}(入市|增持))/, types: ["机会", "格局变化"] },
{ d: "policy", label: "涨跌幅/T+0规则变化", w: 86, re: /(涨跌幅限制[^。]{0,10}(调整|放宽|取消)|T\+0[^。]{0,10}(试点|实施|推出|落地))/ },
{ d: "policy", label: "注册制改革", w: 80, re: /注册制[^。]{0,12}(全面|改革|调整|优化)/ },
{ d: "policy", label: "房地产政策转向", w: 84, re: /房地产[^。]{0,16}(取消限购|限购取消|全面松绑|政策转向)|取消[^。]{0,8}限购/, types: ["机会", "格局变化"] },
{ d: "policy", label: "资本市场纲领文件", w: 82, re: /(新国九条|资本市场[^。]{0,16}(高质量发展|改革[^。]{0,8}落地))/ },
{ d: "policy", label: "量化/程序化交易监管", w: 82, re: /(程序化交易|量化交易|高频交易)[^。]{0,14}(新规|监管|限制|暂停|管理办法)/ },
{ d: "policy", label: "转融通规则变化", w: 80, re: /转融通[^。]{0,10}(暂停|限制|调整|取消)/ },
{ d: "policy", label: "退市标准收紧", w: 80, re: /(退市新规|退市标准[^。]{0,8}收紧|退市[^。]{0,10}新规)/, types: ["风险", "格局变化"] },
{ d: "policy", label: "政策红利指向新产业", w: 78, re: /(低空经济|具身智能|商业航天|数据要素|脑机接口)[^。]{0,20}(政策|试点扩大|补贴|扶持|纳入|规划|意见)/, types: ["机会", "格局变化"], act: "把该方向加进观察名单，盯后续细则与龙头异动；自媒体选题也可以提前占位讲清政策链。" },
{ d: "policy", label: "重点产业补贴扶持", w: 76, re: /(机器人|半导体|新能源|算力|人工智能|固态电池)[^。]{0,22}(补贴|扶持|专项资金|奖励)/, types: ["机会", "格局变化"] },
// 货币财政
{ d: "monetary", label: "央行降准", w: 90, re: /(央行|中国人民银行)[^。]{0,16}(降准|下调存款准备金率)/, types: ["机会", "格局变化"] },
{ d: "monetary", label: "降准", w: 85, re: /降准/, types: ["机会", "格局变化"] },
{ d: "monetary", label: "央行降息/LPR下调", w: 88, re: /(央行|LPR|贷款市场报价利率|政策利率)[^。]{0,16}(降息|下调)/, types: ["机会", "格局变化"] },
{ d: "monetary", label: "美联储利率决议大变", w: 90, re: /美联储[^。]{0,16}(降息|加息)/ },
{ d: "monetary", label: "降息", w: 82, re: /降息/, types: ["机会", "格局变化"] },
{ d: "monetary", label: "加息", w: 80, re: /加息/, types: ["风险", "格局变化"] },
{ d: "monetary", label: "万亿级财政动作", w: 88, re: /(特别国债[^。]{0,14}万亿|万亿[^。]{0,10}(特别国债|刺激|财政|国债))/, types: ["机会", "格局变化"] },
{ d: "monetary", label: "赤字率突破", w: 82, re: /财政赤字率[^。]{0,10}(提高|上调|突破)/ },
{ d: "monetary", label: "地方化债大方案", w: 80, re: /化债[^。]{0,16}(万亿|方案|置换|额度)/, types: ["机会", "格局变化"] },
{ d: "monetary", label: "人民币汇率破位", w: 80, re: /人民币[^。]{0,14}(破7|跌破7|升破7|大幅贬值|大幅升值|贬值[^。]{0,6}%|升值[^。]{0,6}%)/, types: ["风险", "格局变化"] },
{ d: "monetary", label: "央行汇率干预", w: 80, re: /央行[^。]{0,16}(干预汇率|稳汇率|外汇存款准备金率[^。]{0,8}调整)/ },
{ d: "monetary", label: "逆回购大动作", w: 78, re: /逆回购[^。]{0,16}(万亿|利率[^。]{0,6}(下调|上调))/ },
{ d: "monetary", label: "房贷利率大变", w: 78, re: /房贷利率[^。]{0,12}(下调|取消下限|大幅)/, types: ["机会", "格局变化"] },
{ d: "monetary", label: "存款利率调整", w: 72, re: /存款利率[^。]{0,10}(下调|上调)/ },
// 地缘关税
{ d: "geopolitics", label: "关税加征/升级", w: 86, re: /(关税[^。]{0,12}(加征|上调|提高|生效|扩大|翻倍)|加征[^。]{0,10}关税)/ },
{ d: "geopolitics", label: "制裁升级", w: 84, re: /制裁[^。]{0,16}(中国|俄罗斯|伊朗|芯片|企业|实体)/ },
{ d: "geopolitics", label: "制裁", w: 78, re: /制裁/ },
{ d: "geopolitics", label: "战争/军事冲突爆发", w: 92, re: /(宣战|军事冲突|导弹袭击|空袭|战争爆发|武装冲突)/ },
{ d: "geopolitics", label: "停火/和平协议", w: 88, re: /(停火协议|和平协议)[^。]{0,12}(签署|达成|生效)/, types: ["机会", "格局变化"] },
{ d: "geopolitics", label: "台海局势升级", w: 88, re: /台海[^。]{0,14}(军演|封锁|冲突|紧张升级)/ },
{ d: "geopolitics", label: "能源通道受阻", w: 86, re: /(霍尔木兹|红海[^。]{0,12}(封锁|袭击|中断)|石油[^。]{0,10}(禁运|断供))/ },
{ d: "geopolitics", label: "OPEC产量大变", w: 78, re: /OPEC[^。]{0,14}(减产|增产)/ },
{ d: "geopolitics", label: "欧美贸易调查关税", w: 80, re: /(欧盟|美国)[^。]{0,16}(反补贴|反倾销)[^。]{0,12}(关税|调查|税率)/ },
// A股系统性
{ d: "market", label: "千股/百股跌停", w: 92, re: /(千股跌停|百股跌停|跌停潮)/, types: ["风险", "机会"], act: "恐慌里先别动：盯指数止跌、跌停家数收窄和量能企稳，优质资产错杀只列观察清单，等确认信号。" },
{ d: "market", label: "百股/千股涨停", w: 84, re: /(百股涨停|千股涨停|涨停潮)/, types: ["机会", "格局变化"] },
{ d: "market", label: "指数暴跌跳水", w: 86, re: /(沪指|深成指|创业板指|科创50|恒生指数|纳指|标普500|道指|A股|港股|美股)[^。]{0,16}(暴跌|跳水|重挫|大跌|崩盘)/, types: ["风险", "机会"], act: "只观察：等指数止跌与量能确认，错杀的优质股先记观察条件，不因恐慌改计划。" },
{ d: "market", label: "指数暴涨", w: 80, re: /(沪指|深成指|创业板指|科创50|恒生指数|纳指|A股|港股)[^。]{0,16}(暴涨|大涨|飙升|井喷)/, types: ["机会", "格局变化"], horizon: "中期趋势" },
{ d: "market", label: "北向资金大幅进出", w: 76, re: /北向资金[^。]{0,14}(大幅净卖出|大幅净买入|净卖出\s*[1-9]\d{2,}\s*亿|净买入\s*[1-9]\d{2,}\s*亿)/ },
{ d: "market", label: "成交额破万亿", w: 74, re: /两市成交额[^。]{0,14}(突破|超|站上)[^。]{0,8}万亿/, types: ["机会", "格局变化"] },
{ d: "market", label: "退市潮", w: 80, re: /退市[^。]{0,12}(潮|批量|数量[^。]{0,8}新高)/, types: ["风险", "格局变化"] },
{ d: "market", label: "熔断触发", w: 90, re: /(股市熔断|熔断机制[^。]{0,8}触发|触发熔断)/ },
{ d: "market", label: "恐慌错杀优质资产", w: 78, re: /(错杀|恐慌抛售)[^。]{0,16}(优质|龙头|白马|权重)/, types: ["机会", "风险"], act: "把被错杀的优质资产列观察清单，写清企稳确认条件（止跌、量能、基本面无损），条件不到不动手。" },
// AI 跃迁与免费窗口
{ d: "ai", label: "新一代旗舰模型发布", w: 80, re: /新一代[^。]{0,10}(大模型|模型|AI)[^。]{0,16}(发布|推出|上线)/ },
{ d: "ai", label: "模型开源/免费开放", w: 84, re: /(大模型|AI模型|模型)[^。]{0,16}(开源权重|全面开源|免费开放)/, act: "尽快确认开放范围与使用条件，能本地部署或免费调用的先占上，评估能否降你的工具成本。" },
{ d: "ai", label: "头部AI免费额度/降价窗口", w: 84, oppOnly: true, re: /(OpenAI|Anthropic|Claude|Gemini|DeepSeek|字节|阿里|谷歌|Google)[^。]{0,24}(免费开放|免费额度|额度翻倍|价格下调|降价|全面免费)/, act: "去官方渠道确认领取条件与截止时间，先把账号资格和免费额度占上。" },
{ d: "ai", label: "AI视频工具大变", w: 80, re: /(可灵|即梦|Seedance|Runway|Sora|AI视频)[^。]{0,20}(免费|额度|新一代|重大更新|价格下调|降价|突破)/, act: "先领额度/占资格，再用一条视频实测新效果，顺手做成选题抢首发流量。" },
{ d: "ai", label: "AGI里程碑", w: 88, re: /(通用人工智能|AGI)[^。]{0,14}(突破|实现|里程碑|超越)/ },
{ d: "ai", label: "AI推理成本大降", w: 80, re: /(推理成本|算力成本|调用价格)[^。]{0,14}(下降|降低|下调)[^。]{0,10}\d+\s*%/ },
{ d: "ai", label: "英伟达大事件", w: 82, re: /英伟达[^。]{0,20}(新架构|新一代芯片|业绩[^。]{0,8}超预期|暴跌|大跌|暴涨)/ },
{ d: "ai", label: "AI监管立法", w: 80, re: /AI[^。]{0,14}(监管法案|法案[^。]{0,6}通过|立法)|人工智能[^。]{0,14}(法案|立法|监管条例)/, types: ["格局变化", "风险"] },
{ d: "ai", label: "智能体全面开放", w: 76, re: /(智能体|Agent)[^。]{0,16}(全面开放|免费开放|重大突破)/ },
// 芯片算力管制
{ d: "chip", label: "芯片出口管制", w: 88, re: /(芯片[^。]{0,14}出口管制|出口管制[^。]{0,14}芯片)/ },
{ d: "chip", label: "光刻机禁运限制", w: 86, re: /(光刻机|EUV)[^。]{0,14}(禁运|限制|断供|交付[^。]{0,6}暂停)/ },
{ d: "chip", label: "AI芯片对华禁售", w: 86, re: /(英伟达|AMD)[^。]{0,20}(禁售|出口许可|限制[^。]{0,8}中国|对华[^。]{0,8}限制)/ },
{ d: "chip", label: "先进制程禁令", w: 84, re: /先进制程[^。]{0,12}(限制|禁令|管制)/ },
{ d: "chip", label: "半导体管制升级", w: 84, re: /半导体[^。]{0,14}(制裁|禁令|管制升级|出口管制)/ },
{ d: "chip", label: "实体清单扩围", w: 82, re: /实体清单[^。]{0,14}(新增|扩围|列入|加入)/ },
{ d: "chip", label: "AI芯片大额采购转向", w: 74, re: /(AI芯片|芯片)[^。]{0,18}(大额采购|采购承诺|大额订单)/, types: ["格局变化"] },
{ d: "chip", label: "台积电供应中断风险", w: 82, re: /台积电[^。]{0,16}(断供|限制|停产|地震|停工)/ },
// 平台规则与流量红利
{ d: "platform", label: "平台流量扶持/创作激励", w: 80, oppOnly: true, re: /(抖音|小红书|B站|哔哩哔哩|微信视频号|视频号|快手|X平台)[^。]{0,22}(流量扶持|创作激励|分成[^。]{0,8}提高|创作者[^。]{0,10}补贴|扶持计划)/, types: ["机会"], act: "这周内按扶持方向做一条内容实测，抢早期流量，并把数据记录下来复盘。" },
{ d: "platform", label: "平台算法/分成大改", w: 80, re: /(抖音|小红书|B站|哔哩哔哩|微信|快手)[^。]{0,20}(算法[^。]{0,8}调整|推荐规则|分成比例[^。]{0,8}调整|规则[^。]{0,6}大改)/, types: ["格局变化", "机会"] },
{ d: "platform", label: "平台封禁下架", w: 82, re: /(抖音|微信|小红书|B站|哔哩哔哩)[^。]{0,18}(全面封禁|封禁|下架|全面禁止|关闭[^。]{0,8}入口)/, types: ["风险", "格局变化"] },
{ d: "platform", label: "网信监管大动作", w: 78, re: /网信办[^。]{0,16}(新规|整治|约谈|专项行动|管理办法)/, types: ["风险", "格局变化"] },
{ d: "platform", label: "直播带货新规", w: 76, re: /直播带货[^。]{0,14}(新规|监管[^。]{0,6}加强|管理办法)/ },
{ d: "platform", label: "苹果抽成大变", w: 78, re: /苹果[^。]{0,16}(抽成|佣金|分成)[^。]{0,10}(下调|调整|取消)/, types: ["机会", "格局变化"] },
{ d: "platform", label: "游戏版号转向", w: 76, re: /游戏版号[^。]{0,12}(暂停|恢复发放|停发)/ },
{ d: "platform", label: "平台新功能全面开放", w: 72, oppOnly: true, re: /(抖音|快手|小红书|B站|哔哩哔哩|视频号)[^。]{0,20}(新功能[^。]{0,8}全面开放|全面开放|公测|内测[^。]{0,6}开放)/, types: ["机会"], act: "第一时间实测新功能并做成选题，新功能早期通常有流量倾斜。" },
{ d: "platform", label: "全网级选题风口", w: 72, oppOnly: true, re: /(话题|热搜)[^。]{0,18}(阅读量|播放量)[^。]{0,12}亿/, types: ["机会"], horizon: "短期冲击", act: "判断这个风口和你的 AI/股票/工具定位有没有结合点，有就今天出一条蹭热度选题，没有就放过。" },
// 产业拐点
{ d: "industry", label: "固态电池量产突破", w: 80, re: /固态电池[^。]{0,16}(量产|装车|突破|下线)/ },
{ d: "industry", label: "光伏产能出清", w: 76, re: /光伏[^。]{0,18}(限产|产能出清|反内卷|价格[^。]{0,8}反弹)/ },
{ d: "industry", label: "新能源车价格战/补贴转向", w: 76, re: /新能源汽车[^。]{0,18}(价格战[^。]{0,8}结束|补贴[^。]{0,8}(延续|退坡|取消))/ },
{ d: "industry", label: "低空经济商业化", w: 74, re: /低空经济[^。]{0,18}(试点|政策|首飞|商业化|适航)/ },
{ d: "industry", label: "核聚变突破", w: 82, re: /核聚变[^。]{0,16}(突破|点火|净能量|里程碑)/ },
{ d: "industry", label: "量子计算突破", w: 78, re: /量子计算[^。]{0,16}(突破|优越性|里程碑)/ },
{ d: "industry", label: "人形机器人量产订单", w: 80, re: /(人形机器人|机器人)[^。]{0,18}(量产|万台订单|批量交付|量产下线|大额订单)/ },
{ d: "industry", label: "稀土管制/价格异动", w: 80, re: /稀土[^。]{0,16}(出口管制|价格[^。]{0,8}暴涨|配额[^。]{0,8}收紧)/, types: ["风险", "格局变化"] },
{ d: "industry", label: "创新药重磅获批", w: 74, re: /创新药[^。]{0,16}(获批上市|突破性疗法)/ },
// 金融风险黑天鹅
{ d: "risk", label: "金融机构暴雷处置", w: 90, re: /(银行|券商|信托|保险公司)[^。]{0,16}(暴雷|挤兑|破产|被接管|风险处置|接管)/ },
{ d: "risk", label: "房企违约暴雷", w: 84, re: /(房企|房地产企业|开发商)[^。]{0,16}(违约|暴雷|破产|清盘)/ },
{ d: "risk", label: "大额债务违约", w: 80, re: /债务违约[^。]{0,14}(亿|到期|债券)/ },
{ d: "risk", label: "财务造假曝光", w: 82, re: /(财务造假|审计造假|虚增利润)/ },
{ d: "risk", label: "上市公司破产重整", w: 80, re: /(上市公司|大型企业)[^。]{0,16}(破产清算|破产重整|申请重整)/ },
{ d: "risk", label: "强震", w: 84, re: /([6-9](\.\d)?\s*级地震|地震[^。]{0,12}[6-9](\.\d)?\s*级)/ },
{ d: "risk", label: "灾害致停市停产", w: 78, re: /(台风|暴雨|洪水|暴雪)[^。]{0,22}(停市|停产|大面积停电|休市)/ },
{ d: "risk", label: "疫情大流行风险", w: 84, re: /疫情[^。]{0,14}(大流行|封控|快速扩散|全球蔓延)/ },
{ d: "risk", label: "大面积停电", w: 78, re: /(大面积停电|电网[^。]{0,10}故障|全城停电)/ },
{ d: "policy", label: "以旧换新/两新政策", w: 76, re: /(以旧换新|两新政策|大规模设备更新)[^。]{0,22}(政策|补贴|发布|支持|资金|通知|上新)/, types: ["机会", "格局变化"], act: "盯家电与汽车链的补贴细则，你的美的集团/格力电器持仓直接受益于以旧换新，复核其订单与估值变化。" },
{ d: "policy", label: "财政贴息政策", w: 72, re: /(贷款贴息|财政贴息|贴息政策)[^。]{0,18}(延至|延长|出台|发布|支持)/, types: ["机会", "格局变化"], act: "核对贴息适用对象与申请渠道，符合条件就先申请，别等窗口临近才排队。" },
{ d: "ai", label: "视频模型开源权重", w: 78, re: /(视频模型|AI视频)[^。]{0,30}(开源|权重|免费开放)/, act: "先下载权重/确认免费使用条件，用一条视频实测效果，值得的话做成选题抢首发。" },
{ d: "ai", label: "大模型开源放出权重", w: 76, re: /(大模型|AI模型)[^。]{0,26}开源|开源[^。]{0,16}(权重|全套代码)/, act: "确认开源协议与部署门槛，能免费调用或本地部署的先占上，评估能否降工具成本。" },
// 机会窗口（对用户可行动、值得占先机）
{ d: "opportunity", label: "高奖金免费比赛", w: 76, oppOnly: true, re: /((黑客松|大赛|比赛|竞赛)[^。]{0,30}(奖金|奖池)[^。]{0,12}\d+\s*(万美元|万元|万美金)|(奖金|奖池)[^。]{0,12}\d+\s*(万美元|万元)[^。]{0,20}(比赛|大赛|竞赛|黑客松))/, act: "核对报名截止与参赛门槛，免费且能独立完成的先报名占位，再评估投入产出。" },
{ d: "opportunity", label: "头部学生福利窗口", w: 78, oppOnly: true, re: /((GitHub|微软|阿里云|腾讯云|字节跳动|JetBrains|Notion)[^。]{0,26}学生[^。]{0,18}(免费|福利|优惠|额度|认证)|学生[^。]{0,18}(免费|福利|额度)[^。]{0,20}(GitHub|微软|阿里云|腾讯云|字节|JetBrains))/, act: "用学生身份去官方渠道完成认证领取，先把资格和额度占上，注意有效期。" },
{ d: "opportunity", label: "头部平台免费额度窗口", w: 78, oppOnly: true, re: /(阿里云|腾讯云|字节|微软|谷歌|Google|OpenAI|Claude|Gemini|DeepSeek)[^。]{0,24}(免费额度|额度翻倍|全面免费|限时免费|免费开放)/, act: "去官方渠道确认领取条件与截止时间，先领额度再研究用法。" },
];

interface HvJudgment {
score: number; oppScore: number; level: string; horizon: string; domain: string;
types: string; signals: string; reason: string; action: string; window: string;
oppAction: string; oppWindow: string;
}

function hvWindow(text: string): string {
const m1 = text.match(/(?:截止|截至|至|到)\s*(\d{4}年\d{1,2}月\d{1,2}日|\d{1,2}月\d{1,2}日|\d{4}[-/]\d{1,2}[-/]\d{1,2})/);
if (m1?.[1]) return `窗口：原文提到至 ${m1[1]}，以官方页面为准`;
const m2 = text.match(/(\d{1,2}月\d{1,2}日)[^，。]{0,8}(?:截止|结束|关闭)/);
if (m2?.[1]) return `窗口：原文提到 ${m2[1]} 截止，以官方页面为准`;
const m4 = text.match(/(?:延至|延长至|至|到)\s*(\d{4}年底|\d{4}年\d{1,2}月)/);
if (m4?.[1]) return `窗口：原文提到至 ${m4[1]}，以官方页面为准`;
const m3 = text.match(/限时\s*(\d+)\s*天/);
if (m3?.[1]) return `窗口：原文标注限时 ${m3[1]} 天，以官方页面为准`;
if (/(报名截止|领取截止|截止报名|截止领取)/.test(text)) return "窗口：来源提到有截止时间但未给具体日期，以官方页面为准";
return "窗口期：来源未公布，以官方页面为准";
}

function judgeHighValue(title: string, summary: string, source: string, alsoSeenCount: number): HvJudgment {
const empty: HvJudgment = { score: 0, oppScore: 0, level: "", horizon: "", domain: "", types: "", signals: "", reason: "", action: "", window: "", oppAction: "", oppWindow: "" };
const text = title + " " + summary.slice(0, 300);
interface Hit { p: HvPattern; w: number; fromSummary?: boolean }
const hits: Hit[] = [];
for (const p of HV_PATTERNS) {
if (p.re.test(title)) hits.push({ p, w: p.w });
else if (p.re.test(summary.slice(0, 300))) hits.push({ p, w: p.w - 18, fromSummary: true });
}
// 持仓重大事项：名字在标题且有重大事项词
const holdingName = HV_HOLDINGS.find((h) => title.includes(h));
if (holdingName && HV_HOLDING_MAJOR.test(text)) {
hits.push({
p: {
d: "holding", label: `持仓重大事项（${holdingName}）`, w: 86,
re: HV_HOLDING_MAJOR,
types: HV_HOLDING_POSITIVE.test(text) ? ["机会", "格局变化"] : ["风险"],
},
w: 86,
});
}
// 指数大波动幅度：标题出现指数语境 + 大百分比
const pcts = [...title.matchAll(/(\d+(?:\.\d+)?)\s*%/g)].map((m) => Number(m[1]));
const maxPct = pcts.length ? Math.max(...pcts) : 0;
const indexContext = /(沪指|上证指数|深成指|深证成指|创业板指|科创50|恒生指数|恒指|纳指|标普500|道指)/.test(title) && maxPct <= 20;
if (indexContext && maxPct >= 3 && /(跌|涨|跳水|重挫|暴)/.test(title)) {
hits.push({ p: { d: "market", label: `指数单日波动${maxPct}%`, w: 90, re: /$^/, types: ["风险", "机会"] }, w: 90 });
} else if (indexContext && maxPct >= 2 && /(跌|涨|跳水|重挫|暴)/.test(title)) {
hits.push({ p: { d: "market", label: `指数单日波动${maxPct}%`, w: 82, re: /$^/, types: ["风险", "机会"] }, w: 82 });
}
if (hits.length === 0) return empty;
hits.sort((a, b) => b.w - a.w);
// 双分判定：影响分（高价值=改未来走势）与机会分（机会=可行动窗口）分开算，
// 同一事件可同时进两个选项；纯窗口类信号（免费额度/流量扶持/比赛等）只计机会分。
const authority: Record<string, HvDomain[]> = {
"财联社电报": ["monetary", "market", "policy", "holding", "risk"],
"东方财富快讯": ["monetary", "market", "holding", "risk"],
"澎湃新闻": ["policy", "geopolitics", "risk"],
"FT中文网": ["geopolitics", "monetary", "chip"],
"BBC中文": ["geopolitics", "risk"],
"德国之声中文": ["geopolitics", "chip"],
"量子位": ["ai", "chip", "industry"],
"IT之家": ["ai", "chip", "platform"],
};
function scoreHits(subset: Hit[]): { score: number; top: Hit | null } {
if (subset.length === 0) return { score: 0, top: null };
const sorted = [...subset].sort((a, b) => b.w - a.w);
const top = sorted[0] as Hit;
let score = top.w;
const secondDomain = sorted.find((h) => h.p.d !== top.p.d);
if (secondDomain) score += secondDomain.w >= 70 ? 6 : secondDomain.w >= 60 ? 3 : 0;
if (alsoSeenCount >= 2) score += 8;
else if (alsoSeenCount === 1) score += 5;
if ((authority[source] ?? []).includes(top.p.d)) score += 3;
if (top.p.label === "全网级选题风口" && relatedTerms(title, summary).length === 0) score -= 15;
if (/(传闻|据传|网传|未经证实|辟谣|不实消息)/.test(title)) score = Math.min(score, 55);
if (/(预期|预计|有望|或将|可能将|或迎来)/.test(title)
&& !/(宣布|决定|发布|印发|通过|生效|实施|落地|签署|达成)/.test(title)) {
score = Math.min(score, 66);
}
if (/(评论[：:]|分析师|机构认为|研报|策略报告|观点[：:]|起底|算盘|博弈|深度解析|舆论聚焦)/.test(title)) score -= 14;
if (/(答记者问|政策解读|一文读懂|解读[：:])/.test(title)) score -= 8;
if (/(实施以来|惠及[^。]{0,10}亿|带动[^。]{0,10}亿)/.test(title)) score -= 12;
// 事件只出现在摘要、标题没提的，多半不是这条新闻的主事件，压到门槛下
if (top.fromSummary && alsoSeenCount === 0) score = Math.min(score, 68);
if (/(净利润同比|营收同比|业绩快报|一季报|半年报|三季报|年报)/.test(title)
&& !/(暴|亏损|超预期|腰斩|扭亏|大幅|翻倍|预亏|预增)/.test(title)) {
score = Math.min(score, 60);
}
if (/(上线新功能|版本更新|发布新品|推出新款|小幅更新)/.test(title)
&& top.w < 84) score = Math.min(score, 60);
if (/(明星|演唱会|票房|综艺|粉丝|偶像)/.test(title)) score = Math.min(score, 40);
if (/(收盘涨|收盘跌|收涨|收跌)/.test(title) && maxPct < 1.5 && top.w < 80) {
score = Math.min(score, 60);
}
if (source === "反斗限免" && top.w < 84) score = Math.min(score, 62);
return { score: Math.max(0, Math.min(100, Math.round(score))), top };
}
const impact = scoreHits(hits.filter((h) => !h.p.oppOnly));
const opp = scoreHits(hits.filter((h) =>
(h.p.types ?? HV_DOMAIN_META[h.p.d].types).includes("机会")));
const score = impact.score;
const oppScore = opp.score;
if (score < HV_THRESHOLD && oppScore < HV_THRESHOLD) return { ...empty, score, oppScore };
const chosen = (score >= HV_THRESHOLD ? impact.top : opp.top) as Hit;
const meta = HV_DOMAIN_META[chosen.p.d];
const typeSet = new Set<string>();
for (const h of hits.filter((x) => x.w >= 65)) {
for (const t of h.p.types ?? HV_DOMAIN_META[h.p.d].types) typeSet.add(t);
}
if (typeSet.size === 0) for (const t of meta.types) typeSet.add(t);
const types = ["机会", "风险", "格局变化"].filter((t) => typeSet.has(t));
const signals = [...new Set(hits.filter((h) => h.w >= 65).map((h) => h.p.label))].slice(0, 3);
const corroborate = alsoSeenCount > 0 ? `另有 ${alsoSeenCount} 家来源报道同一事件，影响力有佐证。` : "";
const oppMeta = opp.top ? HV_DOMAIN_META[opp.top.p.d] : meta;
return {
score,
oppScore,
level: score >= 88 ? "一级" : score >= 79 ? "二级" : score >= HV_THRESHOLD ? "三级" : "",
horizon: chosen.p.horizon ?? meta.horizon,
domain: meta.label,
types: types.join("、"),
signals: signals.join("、"),
reason: `命中「${signals.join("、")}」信号。${meta.chain}${corroborate}`,
action: chosen.p.act ?? meta.action,
window: oppScore >= HV_THRESHOLD ? hvWindow(text) : "",
oppAction: oppScore >= HV_THRESHOLD && opp.top ? (opp.top.p.act ?? oppMeta.action) : "",
oppWindow: oppScore >= HV_THRESHOLD ? hvWindow(text) : "",
};
}

function normalizeTitle(t: string): string {
return t.replace(/[\s，。！？、；：“”‘’「」『』《》〈〉()（）[\]·…—\-_|/\\:：;,.!?'"`~@#$%^&*+=<>]/g, "").toLowerCase();
}

function decodeEntities(s: string): string {
return s
.replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1")
.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"')
.replace(/&#39;|&apos;/g, "'").replace(/&nbsp;/g, " ")
.replace(/&#(\d+);/g, (_, n: string) => String.fromCodePoint(Number(n)))
.replace(/&amp;/g, "&");
}

function stripHtml(s: string): string {
return decodeEntities(s)
.replace(/<script[\s\S]*?<\/script>/gi, " ")
.replace(/<style[\s\S]*?<\/style>/gi, " ")
.replace(/<[^>]+>/g, " ")
.replace(/\s+/g, " ")
.trim();
}

function tagText(block: string, tag: string): string {
const m = block.match(new RegExp(`<${tag}(?:\\s[^>]*)?>([\\s\\S]*?)</${tag}>`, "i"));
return m?.[1]? stripHtml(m[1]): "";
}

function parseDate(s: string): number | null {
if (!s) return null;
const t = Date.parse(s);
return Number.isFinite(t)? t: null;
}

function parseRss(xml: string, def: SourceDef): RawArticle[] {
const head = xml.slice(0, 900_000);
const blocks = head.match(/<item[\s>][\s\S]*?<\/item>/gi)?? [];
const out: RawArticle[] = [];
for (const block of blocks.slice(0, 30)) {
const title = tagText(block, "title");
let link = tagText(block, "link");
if (!link) {
const href = block.match(/<link[^>]*href="([^"]+)"/i);
link = href?.[1]?? "";
}
if (!title ||!link.startsWith("http")) continue;
const summary = (tagText(block, "description") || tagText(block, "content:encoded")).replace(/点击查看原文\s*>?/g, "").trim().slice(0, 600);
const rawDate = parseDate(tagText(block, "pubDate") || tagText(block, "dc:date"));
const publishedAt = rawDate === null ? null : rawDate + (def.tzFixHours ?? 0) * 3600_000;
out.push({
title: title.slice(0, 200),
summary: summary === title? "": summary,
url: link,
source: def.name,
category: categorize(title, summary, def.category),
publishedAt,
});
}
return out;
}

async function fetchText(url: string, signal: AbortSignal): Promise<string> {
const timeout = AbortSignal.timeout(9000);
const combined = typeof AbortSignal.any === "function"? AbortSignal.any([signal, timeout]): timeout;
const res = await fetch(url, {
signal: combined,
headers: { "User-Agent": "Mozilla/5.0 (compatible; MuseNews/1.0)", Accept: "*/*"},
redirect: "follow",
});
if (!res.ok) throw new Error(`HTTP ${res.status}`);
return res.text();
}

function asRecord(v: unknown): Record<string, unknown> {
return v!== null && typeof v === "object"? (v as Record<string, unknown>): {};
}
function asArray(v: unknown): unknown[] {
return Array.isArray(v)? v: [];
}
function asString(v: unknown): string {
return typeof v === "string"? v: typeof v === "number"? String(v): "";
}

function parseThepaper(json: unknown, def: SourceDef): RawArticle[] {
const data = asRecord(asRecord(json).data);
const out: RawArticle[] = [];
for (const section of ["editorHandpicked", "hotNews", "financialInformationNews"]) {
for (const raw of asArray(data[section]).slice(0, 15)) {
const it = asRecord(raw);
const title = asString(it.name).trim();
const contId = asString(it.contId);
if (!title ||!contId) continue;
const pubLong = typeof it.pubTimeLong === "number"? it.pubTimeLong: null;
out.push({
title: title.slice(0, 200),
summary: "",
url: `https://www.thepaper.cn/newsDetail_forward_${contId}`,
source: def.name,
category: categorize(title, "", section === "financialInformationNews"? "财经": def.category),
publishedAt: pubLong,
});
}
}
return out;
}

function parseCls(json: unknown, def: SourceDef): RawArticle[] {
const rows = asArray(asRecord(asRecord(json).data).roll_data);
const out: RawArticle[] = [];
for (const raw of rows.slice(0, 30)) {
const it = asRecord(raw);
const brief = stripHtml(asString(it.brief) || asString(it.content));
const rawTitle = stripHtml(asString(it.title));
const id = asString(it.id);
if (!brief ||!id) continue;
// 电报常无标题：取正文第一句作标题（原文摘录，不改写）
const firstSentence = brief.split("。")[0]?? brief;
const title = (rawTitle || firstSentence).slice(0, 120);
const ctime = typeof it.ctime === "number"? it.ctime * 1000: null;
out.push({
title,
summary: brief.slice(0, 600),
url: `https://www.cls.cn/detail/${id}`,
source: def.name,
category: categorize(title, brief, def.category),
publishedAt: ctime,
});
}
return out;
}

function parseEastmoney(json: unknown, def: SourceDef): RawArticle[] {
const rows = asArray(asRecord(asRecord(json).data).fastNewsList);
const out: RawArticle[] = [];
for (const raw of rows.slice(0, 30)) {
const it = asRecord(raw);
const summary = stripHtml(asString(it.summary));
const rawTitle = stripHtml(asString(it.title));
const title = (rawTitle || (summary.split("。")[0]?? summary)).slice(0, 120);
if (!title) continue;
const code = asString(it.code);
const url = asString(it.url) || asString(it.uniqueUrl) || (code ? `https://finance.eastmoney.com/a/${code}.html` : "https://kuaixun.eastmoney.com/");
const showTime = asString(it.showTime);
out.push({
title,
summary: summary.slice(0, 600),
url: url.startsWith("http")? url: "https://kuaixun.eastmoney.com/",
source: def.name,
category: categorize(title, summary, def.category),
publishedAt: parseDate(showTime.replace(" ", "T") + "+08:00"),
});
}
return out;
}

function parseBaiduHot(json: unknown): RawHot[] {
const cards = asArray(asRecord(asRecord(json).data).cards);
const first = asRecord(cards[0]);
const inner = asArray(asArray(first.content)[0]? asRecord(asArray(first.content)[0]).content: []);
const out: RawHot[] = [];
let rank = 0;
for (const raw of inner) {
const it = asRecord(raw);
const word = asString(it.word).trim();
const url = asString(it.url);
if (!word ||!url) continue;
if (it.isTop === true) {
out.push({ board: "baidu", rank: 0, title: word, url, heat: null, tag: "置顶"});
continue;
}
rank += 1;
const tag = asString(it.newHotName) || asString(it.labelTagName) || null;
out.push({ board: "baidu", rank, title: word, url, heat: null, tag});
if (rank >= 50) break;
}
return out;
}

const TOUTIAO_LABELS: Record<string, string> = { hot: "热", new: "新", boil: "沸", burst: "爆"};

function parseToutiaoHot(json: unknown): RawHot[] {
const rows = asArray(asRecord(json).data);
const out: RawHot[] = [];
rows.slice(0, 50).forEach((raw, i) => {
const it = asRecord(raw);
const title = asString(it.Title).trim();
const url = asString(it.Url);
if (!title ||!url) return;
const heatRaw = asString(it.HotValue);
const heatNum = Number(heatRaw);
const heat = Number.isFinite(heatNum) && heatNum > 0
? heatNum >= 10000? `${(heatNum / 10000).toFixed(1)}万`: String(heatNum)
: null;
out.push({
board: "toutiao",
rank: i + 1,
title,
url,
heat,
tag: TOUTIAO_LABELS[asString(it.Label)]?? null,
});
});
return out;
}

async function fetchSource(def: SourceDef, signal: AbortSignal): Promise<SourceResult> {
const started = Date.now();
try {
const text = await fetchText(def.url, signal);
let articles: RawArticle[] = [];
let hot: RawHot[] = [];
if (def.kind === "rss") articles = parseRss(text, def);
else if (def.kind === "thepaper") articles = parseThepaper(JSON.parse(text) as unknown, def);
else if (def.kind === "cls") articles = parseCls(JSON.parse(text) as unknown, def);
else if (def.kind === "eastmoney") articles = parseEastmoney(JSON.parse(text) as unknown, def);
else if (def.kind === "baiduHot") hot = parseBaiduHot(JSON.parse(text) as unknown);
else hot = parseToutiaoHot(JSON.parse(text) as unknown);
const count = articles.length + hot.length;
if (count === 0) throw new Error("返回为空");
return { key: def.key, name: def.name, ok: true, count, latencyMs: Date.now() - started, error: null, articles, hot};
} catch (e) {
const msg = e instanceof Error? e.message: String(e);
return {
key: def.key, name: def.name, ok: false, count: 0,
latencyMs: Date.now() - started,
error: /abort|timeout|timed out/i.test(msg) ? "请求超时" : msg.slice(0, 120),
articles: [], hot: [],
};
}
}

interface Aggregate {
articles: (RawArticle & { dedupeKey: string; alsoSeen: { source: string; url: string}[]})[];
hot: RawHot[];
okBoards: string[];
results: SourceResult[];
}

async function aggregate(signal: AbortSignal): Promise<Aggregate> {
const results = await Promise.all(SOURCES.map((d) => fetchSource(d, signal)));
if (!results.some((r) => r.ok)) {
throw new Error("所有来源暂时都抓不到，已保留上次数据");
}
const byKey = new Map<string, Aggregate["articles"][number]>();
const futureLimit = Date.now() + 15 * 60_000;
for (const r of results) {
for (const raw of r.articles) {
// 个别来源把北京时间当 UTC 标，发布时间会超前数小时；超前即不用，改显入库时间
const a = raw.publishedAt !== null && raw.publishedAt > futureLimit ? { ...raw, publishedAt: null } : raw;
const key = normalizeTitle(a.title);
if (!key) continue;
const existing = byKey.get(key);
if (!existing) {
byKey.set(key, {...a, dedupeKey: key, alsoSeen: []});
} else {
if (existing.source!== a.source &&!existing.alsoSeen.some((s) => s.source === a.source)) {
existing.alsoSeen.push({ source: a.source, url: a.url});
}
if (!existing.summary && a.summary) existing.summary = a.summary;
if (existing.publishedAt === null && a.publishedAt!== null) existing.publishedAt = a.publishedAt;
}
}
}
const hot = results.flatMap((r) => r.hot);
const okBoards = results.filter((r) => r.ok && r.hot.length > 0).map((r) => r.key);
return { articles: [...byKey.values()], hot, okBoards, results};
}

async function saveAggregate(ctx: Ctx, agg: Aggregate): Promise<void> {
const db = ctx.db<typeof schema>();
const now = Date.now();
const existing = await db.select({
id: schema.articles.id, k: schema.articles.dedupeKey,
title: schema.articles.title, summary: schema.articles.summary,
source: schema.articles.source, alsoSeen: schema.articles.alsoSeen,
hvScore: schema.articles.hvScore,
}).from(schema.articles);
const existingKeys = new Set(existing.map((r) => r.k));
const newCount = agg.articles.filter((a) =>!existingKeys.has(a.dedupeKey)).length;
const hvMetaRows = await db.select().from(schema.meta)
.where(eq(schema.meta.key, "hv_rules_version"));
const hvRulesStale = hvMetaRows[0]?.value !== HV_RULES_VERSION;
const aggKeys = new Set(agg.articles.map((a) => a.dedupeKey));

const statements: BatchItem<"sqlite">[] = [];
// 库存回溯：规则版本变化或尚未判定过的旧文章，本次刷新一并补判
for (const r of existing) {
if (aggKeys.has(r.k)) continue;
if (!hvRulesStale && r.hvScore >= 0) continue;
let alsoCount = 0;
try {
const parsed = JSON.parse(r.alsoSeen) as unknown;
if (Array.isArray(parsed)) alsoCount = parsed.length;
} catch { /* keep 0 */}
const hv = judgeHighValue(r.title, r.summary, r.source, alsoCount);
statements.push(db.update(schema.articles).set({
hvScore: hv.score, hvLevel: hv.level, hvHorizon: hv.horizon,
hvDomain: hv.domain, hvTypes: hv.types, hvSignals: hv.signals,
hvReason: hv.reason, hvAction: hv.action, hvWindow: hv.window,
oppScore: hv.oppScore, oppAction: hv.oppAction, oppWindow: hv.oppWindow,
}).where(eq(schema.articles.id, r.id)));
}
for (const a of agg.articles) {
const terms = relatedTerms(a.title, a.summary);
const hv = judgeHighValue(a.title, a.summary, a.source, a.alsoSeen.length);
const hvFields = {
hvScore: hv.score, hvLevel: hv.level, hvHorizon: hv.horizon,
hvDomain: hv.domain, hvTypes: hv.types, hvSignals: hv.signals,
hvReason: hv.reason, hvAction: hv.action, hvWindow: hv.window,
oppScore: hv.oppScore, oppAction: hv.oppAction, oppWindow: hv.oppWindow,
};
statements.push(
db.insert(schema.articles).values({
dedupeKey: a.dedupeKey,
title: a.title,
summary: a.summary,
url: a.url,
source: a.source,
category: a.category,
related: terms.length > 0? 1: 0,
relatedTerms: terms.join("、"),
alsoSeen: JSON.stringify(a.alsoSeen),
publishedAt: a.publishedAt,
firstSeenAt: now,
...hvFields,
}).onConflictDoUpdate({
target: schema.articles.dedupeKey,
set: {
title: a.title,
source: a.source,
category: a.category,
summary: a.summary,
url: a.url,
publishedAt: a.publishedAt,
alsoSeen: JSON.stringify(a.alsoSeen),
related: terms.length > 0? 1: 0,
relatedTerms: terms.join("、"),
...hvFields,
},
}),
);
}
for (const board of agg.okBoards) {
statements.push(db.delete(schema.hotItems).where(eq(schema.hotItems.board, board)));
}
if (agg.hot.length > 0) {
statements.push(db.insert(schema.hotItems).values(agg.hot.map((h) => ({...h, fetchedAt: now}))));
}
for (const r of agg.results) {
statements.push(
db.insert(schema.sourceStatus).values({
sourceKey: r.key, name: r.name, ok: r.ok? 1: 0,
itemCount: r.count, latencyMs: r.latencyMs, error: r.error,
checkedAt: now, succeededAt: r.ok? now: null,
}).onConflictDoUpdate({
target: schema.sourceStatus.sourceKey,
set: {
name: r.name, ok: r.ok? 1: 0, itemCount: r.count,
latencyMs: r.latencyMs, error: r.error, checkedAt: now,
...(r.ok? { succeededAt: now}: {}),
},
}),
);
}
for (const u of UNAVAILABLE) {
statements.push(
db.insert(schema.sourceStatus).values({
sourceKey: u.key, name: u.name, ok: 0, itemCount: 0,
latencyMs: null, error: u.error, checkedAt: now, succeededAt: null,
}).onConflictDoUpdate({
target: schema.sourceStatus.sourceKey,
set: { name: u.name, ok: 0, error: u.error, checkedAt: now},
}),
);
}
statements.push(db.delete(schema.articles).where(lt(schema.articles.firstSeenAt, now - KEEP_MS)));
const metaRows: [string, string][] = [
["last_checked_at", String(now)],
["last_completed_at", String(now)],
["last_new_count", String(newCount)],
["hv_rules_version", HV_RULES_VERSION],
];
for (const [k, v] of metaRows) {
statements.push(
db.insert(schema.meta).values({ key: k, value: v})
.onConflictDoUpdate({ target: schema.meta.key, set: { value: v}}),
);
}
const [first,...rest] = statements;
if (first) await db.batch([first,...rest]);
}

async function runRefresh(ctx: Ctx): Promise<void> {
await refreshData(ctx, REFRESH_KEY, {
label: "新闻",
timeoutMs: 60_000,
fetch: (signal) => aggregate(signal),
save: (agg) => saveAggregate(ctx, agg),
});
}

const articleOut = z.object({
id: z.number(),
title: z.string(),
summary: z.string(),
url: z.string(),
source: z.string(),
category: z.string(),
related: z.boolean(),
relatedTerms: z.string(),
alsoSeen: z.array(z.object({ source: z.string(), url: z.string()})),
publishedAt: z.number().nullable(),
firstSeenAt: z.number(),
highValue: z.boolean(),
hvScore: z.number(),
hvLevel: z.string(),
hvHorizon: z.string(),
hvDomain: z.string(),
hvTypes: z.string(),
hvSignals: z.string(),
hvReason: z.string(),
hvAction: z.string(),
opportunity: z.boolean(),
oppScore: z.number(),
oppAction: z.string(),
oppWindow: z.string(),
});

const hotOut = z.object({
board: z.string(),
rank: z.number(),
title: z.string(),
url: z.string(),
heat: z.string().nullable(),
tag: z.string().nullable(),
fetchedAt: z.number(),
bothBoards: z.boolean(),
});

const favoriteOut = z.object({
id: z.number(),
kind: z.string(),
title: z.string(),
url: z.string(),
source: z.string(),
summary: z.string(),
createdAt: z.number(),
});

const sourceOut = z.object({
key: z.string(),
name: z.string(),
ok: z.boolean(),
count: z.number(),
latencyMs: z.number().nullable(),
error: z.string().nullable(),
checkedAt: z.number().nullable(),
succeededAt: z.number().nullable(),
});

async function loadNews(ctx: Ctx) {
const db = ctx.db<typeof schema>();
const [articleRows, hotRows, favRows, sourceRows, metaRows, status] = await Promise.all([
db.select().from(schema.articles).orderBy(desc(schema.articles.id)).limit(600),
db.select().from(schema.hotItems).orderBy(asc(schema.hotItems.board), asc(schema.hotItems.rank)),
db.select().from(schema.favorites).orderBy(desc(schema.favorites.createdAt)),
db.select().from(schema.sourceStatus),
db.select().from(schema.meta),
refreshStatus(ctx, REFRESH_KEY),
]);
const metaMap = new Map(metaRows.map((m) => [m.key, m.value]));
const baiduTitles = new Set(hotRows.filter((h) => h.board === "baidu").map((h) => normalizeTitle(h.title)));
const toutiaoTitles = new Set(hotRows.filter((h) => h.board === "toutiao").map((h) => normalizeTitle(h.title)));

const articlesAll = articleRows
.map((r) => {
let alsoSeen: { source: string; url: string}[] = [];
try {
const parsed = JSON.parse(r.alsoSeen) as unknown;
if (Array.isArray(parsed)) {
alsoSeen = parsed.flatMap((p) => {
const rec = asRecord(p);
const source = asString(rec.source);
const url = asString(rec.url);
return source && url? [{ source, url}]: [];
});
}
} catch { /* keep empty */}
return {
id: r.id, title: r.title, summary: r.summary, url: r.url,
source: r.source, category: r.category, related: r.related === 1,
relatedTerms: r.relatedTerms, alsoSeen,
publishedAt: r.publishedAt, firstSeenAt: r.firstSeenAt,
highValue: r.hvScore >= HV_THRESHOLD,
hvScore: r.hvScore, hvLevel: r.hvLevel, hvHorizon: r.hvHorizon,
hvDomain: r.hvDomain, hvTypes: r.hvTypes, hvSignals: r.hvSignals, hvReason: r.hvReason,
hvAction: r.hvAction,
opportunity: r.oppScore >= HV_THRESHOLD,
oppScore: r.oppScore, oppAction: r.oppAction, oppWindow: r.oppWindow,
};
})
.sort((a, b) => (b.publishedAt?? b.firstSeenAt) - (a.publishedAt?? a.firstSeenAt));
// 头条取最新 300 条；高价值/机会够格条目即使更旧也保留，不被上限挤掉
const head = articlesAll.slice(0, 300);
const headIds = new Set(head.map((a) => a.id));
const extras = articlesAll.filter((a) => !headIds.has(a.id) && (a.highValue || a.opportunity)).slice(0, 60);
const articles = [...head, ...extras];

const order = new Map(SOURCES.map((s, i) => [s.key, i]));
const sources = sourceRows
.map((r) => ({
key: r.sourceKey, name: r.name, ok: r.ok === 1, count: r.itemCount,
latencyMs: r.latencyMs, error: r.error,
checkedAt: r.checkedAt, succeededAt: r.succeededAt,
}))
.sort((a, b) => (order.get(a.key)?? 99) - (order.get(b.key)?? 99));

return {
articles,
hot: hotRows.map((h) => ({
board: h.board, rank: h.rank, title: h.title, url: h.url,
heat: h.heat, tag: h.tag, fetchedAt: h.fetchedAt,
bothBoards: baiduTitles.has(normalizeTitle(h.title)) && toutiaoTitles.has(normalizeTitle(h.title)),
})),
favorites: favRows.map((f) => ({
id: f.id, kind: f.kind, title: f.title, url: f.url,
source: f.source, summary: f.summary, createdAt: f.createdAt,
})),
sources,
lastCheckedAt: Number(metaMap.get("last_checked_at")?? 0) || null,
lastCompletedAt: Number(metaMap.get("last_completed_at")?? 0) || null,
lastNewCount: Number(metaMap.get("last_new_count")?? 0),
relatedKeywords: RELATED_KEYWORDS,
status,
};
}

const newsResponse = z.object({
articles: z.array(articleOut),
hot: z.array(hotOut),
favorites: z.array(favoriteOut),
sources: z.array(sourceOut),
lastCheckedAt: z.number().nullable(),
lastCompletedAt: z.number().nullable(),
lastNewCount: z.number(),
relatedKeywords: z.array(z.string()),
status: refreshStatusSchema,
});

export const Actions = {
getNews: defineAction({
description: "读取头条、双热榜、收藏与来源状态；数据过期时先刷新再返回。",
request: z.object({}),
response: newsResponse,
async handler(ctx): Promise<z.infer<typeof newsResponse>> {
const db = ctx.db<typeof schema>();
const metaRows = await db.select().from(schema.meta).where(eq(schema.meta.key, "last_completed_at"));
const last = Number(metaRows[0]?.value?? 0);
if (!last || Date.now() - last > STALE_MS) {
await runRefresh(ctx).catch(() => undefined);
}
return loadNews(ctx);
},
}),

refreshNews: defineAction({
description: "立即重新抓取全部新闻来源与热榜并入库（手动刷新与每日定时快照共用）。",
request: z.object({}),
response: newsResponse,
async handler(ctx): Promise<z.infer<typeof newsResponse>> {
await runRefresh(ctx).catch(() => undefined);
ctx.invalidateQueries();
return loadNews(ctx);
},
}),

toggleFavorite: defineAction({
description: "收藏或取消收藏一条头条/热榜条目，持久保存原文链接。",
request: z.object({
kind: z.enum(["article", "hot"]),
title: z.string().trim().min(1).max(300),
url: z.string().min(1).max(2000),
source: z.string().trim().min(1).max(60),
summary: z.string().max(600).default(""),
}),
response: z.object({ favorited: z.boolean()}),
async handler(ctx, args) {
const db = ctx.db<typeof schema>();
const existing = await db.select().from(schema.favorites)
.where(eq(schema.favorites.refUrl, args.url)).limit(1);
if (existing.length > 0) {
await db.delete(schema.favorites).where(eq(schema.favorites.refUrl, args.url));
ctx.invalidateQueries();
return { favorited: false};
}
await db.insert(schema.favorites).values({
kind: args.kind, refUrl: args.url, title: args.title,
url: args.url, source: args.source, summary: args.summary,
createdAt: Date.now(),
});
ctx.invalidateQueries();
return { favorited: true};
},
}),
} satisfies ActionsModule;
