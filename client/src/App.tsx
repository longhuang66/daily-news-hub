import { useEffect, useMemo, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { SafeAreaTopScrim } from "@hatch/space-sdk/client";
import { api, type ApiResponse } from "./api";

type News = ApiResponse<typeof api, "getNews">;
type Article = News["articles"][number];
type DisplayArticle = Article & { mergedCount?: number };
type HotItem = News["hot"][number];

const CATEGORIES = ["全部", "高价值", "机会", "国内", "国际", "财经", "科技", "AI", "社会", "与你相关"] as const;
type Tab = "headlines" | "hot" | "favorites";

const TZ = "Asia/Shanghai";

function fmtClock(ms: number | null): string {
  if (!ms) return "-";
  return new Intl.DateTimeFormat("zh-CN", {
    timeZone: TZ, hour: "2-digit", minute: "2-digit", hour12: false,
  }).format(new Date(ms));
}

function fmtAbsolute(ms: number): string {
  return new Intl.DateTimeFormat("zh-CN", {
    timeZone: TZ, month: "numeric", day: "numeric",
    hour: "2-digit", minute: "2-digit", hour12: false,
  }).format(new Date(ms));
}

function fmtRelative(ms: number, now: number): string {
  const diff = Math.max(0, now - ms);
  const min = Math.floor(diff / 60000);
  if (min < 1) return "刚刚";
  if (min < 60) return `${min}分钟前`;
  const hour = Math.floor(min / 60);
  if (hour < 24) return `${hour}小时前`;
  return `${Math.floor(hour / 24)}天前`;
}

function StarButton({ active, label, onClick, disabled }: {
  active: boolean; label: string; onClick: () => void; disabled: boolean;
}) {
  return (
    <button
      type="button"
      aria-label={label}
      aria-pressed={active}
      disabled={disabled}
      onClick={onClick}
      className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full text-lg leading-none disabled:opacity-40"
      style={{ color: active ? "var(--heat)" : "var(--dim)" }}
    >
      {active ? "★" : "☆"}
    </button>
  );
}

export function App() {
  const queryClient = useQueryClient();
  const [tab, setTab] = useState<Tab>("headlines");
  const [category, setCategory] = useState<string>("全部");
  const [board, setBoard] = useState<"baidu" | "toutiao">("baidu");
  const [query, setQuery] = useState("");
  const [expanded, setExpanded] = useState<Set<number>>(new Set());
  const [showSources, setShowSources] = useState(false);
  const [now, setNow] = useState(() => Date.now());
  // 阅读快照：自动刷新拿到新头条时先提示，不打断正在读的列表
  const [snapshot, setSnapshot] = useState<Article[] | null>(null);
  const [pendingNew, setPendingNew] = useState(0);
  const appliedAtRef = useRef<number | null>(null);
  const manualRef = useRef(false);

  const news = useQuery({
    queryKey: ["news"],
    queryFn: () => api.getNews({}),
    staleTime: 60_000,
  });
  const data = news.data;

  const refresh = useMutation({
    mutationFn: () => api.refreshNews({}),
    onError: () => {},
    onSuccess: (fresh) => {
      queryClient.setQueryData(["news"], fresh);
      if (manualRef.current) {
        setSnapshot(fresh.articles);
        appliedAtRef.current = fresh.lastCompletedAt;
        setPendingNew(0);
        manualRef.current = false;
      }
    },
  });

  const favorite = useMutation({
    mutationFn: (args: { kind: "article" | "hot"; title: string; url: string; source: string; summary: string }) =>
      api.toggleFavorite(args),
    onSettled: () => queryClient.invalidateQueries({ queryKey: ["news"] }),
  });

  // 打开即刷新（服务端按过期判断），在页每 2 分钟自动刷新
  useEffect(() => {
    const t = setInterval(() => {
      setNow(Date.now());
      if (document.visibilityState === "visible") refresh.mutate();
    }, 120_000);
    const tick = setInterval(() => setNow(Date.now()), 30_000);
    return () => { clearInterval(t); clearInterval(tick); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // 新数据到达：首次直接应用；之后若有新增，先挂提示条
  useEffect(() => {
    if (!data) return;
    if (snapshot === null || appliedAtRef.current === null) {
      setSnapshot(data.articles);
      appliedAtRef.current = data.lastCompletedAt;
      return;
    }
    if (data.lastCompletedAt && data.lastCompletedAt !== appliedAtRef.current) {
      if (data.lastNewCount > 0 && tab === "headlines") {
        setPendingNew(data.lastNewCount);
      } else {
        setSnapshot(data.articles);
        appliedAtRef.current = data.lastCompletedAt;
        setPendingNew(0);
      }
    }
  }, [data, snapshot, tab]);

  const favUrls = useMemo(
    () => new Set((data?.favorites ?? []).map((f) => f.url)),
    [data?.favorites],
  );

  const articles = snapshot ?? data?.articles ?? [];
  const filtered = useMemo<DisplayArticle[]>(() => {
    let list = articles;
    if (category === "高价值") {
      list = list.filter((a) => a.highValue)
        .slice()
        .sort((a, b) => b.hvScore - a.hvScore || (b.publishedAt ?? b.firstSeenAt) - (a.publishedAt ?? a.firstSeenAt));
    } else if (category === "机会") {
      list = list.filter((a) => a.opportunity)
        .slice()
        .sort((a, b) => b.oppScore - a.oppScore || (b.publishedAt ?? b.firstSeenAt) - (a.publishedAt ?? a.firstSeenAt));
    } else if (category === "与你相关") {
      list = list.filter((a) => a.related)
        .slice()
        .sort((a, b) => (b.publishedAt ?? b.firstSeenAt) - (a.publishedAt ?? a.firstSeenAt));
    } else if (category !== "全部") {
      list = list.filter((a) => a.category === category);
    }
    const q = query.trim();
    if (q) list = list.filter((a) => a.title.includes(q) || a.summary.includes(q) || a.source.includes(q));
    // 高价值/机会里同信号同日的跟进报道合并成一条，避免同一事件刷屏
    if ((category === "高价值" || category === "机会") && !q) {
      const seen = new Map<string, DisplayArticle>();
      const out: DisplayArticle[] = [];
      for (const a of list) {
        const signal = a.hvSignals.split("、")[0] ?? "";
        const day = new Intl.DateTimeFormat("zh-CN", { timeZone: TZ, year: "numeric", month: "2-digit", day: "2-digit" })
          .format(new Date(a.publishedAt ?? a.firstSeenAt));
        const key = signal ? `${signal}|${day}` : `id-${a.id}`;
        const prev = seen.get(key);
        if (prev) {
          prev.mergedCount = (prev.mergedCount ?? 1) + 1;
        } else {
          const copy: DisplayArticle = { ...a, mergedCount: 1 };
          seen.set(key, copy);
          out.push(copy);
        }
      }
      return out;
    }
    return list;
  }, [articles, category, query]);

  const hotByBoard = useMemo(() => ({
    baidu: (data?.hot ?? []).filter((h) => h.board === "baidu"),
    toutiao: (data?.hot ?? []).filter((h) => h.board === "toutiao"),
  }), [data?.hot]);

  // 角标与列表一致：同信号同日的跟进报道合并后计数
  const mergedCountOf = (list: Article[]) => new Set(list.map((a) => {
    const signal = a.hvSignals.split("、")[0] ?? "";
    const day = new Intl.DateTimeFormat("zh-CN", { timeZone: TZ, year: "numeric", month: "2-digit", day: "2-digit" })
      .format(new Date(a.publishedAt ?? a.firstSeenAt));
    return signal ? `${signal}|${day}` : `id-${a.id}`;
  })).size;
  const highValueCount = mergedCountOf(articles.filter((a) => a.highValue));
  const opportunityCount = mergedCountOf(articles.filter((a) => a.opportunity));
  const okSources = (data?.sources ?? []).filter((s) => s.ok).length;
  const totalSources = data?.sources.length ?? 0;

  const applyPending = () => {
    if (!data) return;
    setSnapshot(data.articles);
    appliedAtRef.current = data.lastCompletedAt;
    setPendingNew(0);
    window.scrollTo({ top: 0, behavior: "smooth" });
  };

  const toggleExpand = (id: number) =>
    setExpanded((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id); else next.add(id);
      return next;
    });

  const favArticle = (a: Article) => favorite.mutate({
    kind: "article", title: a.title, url: a.url, source: a.source, summary: a.summary,
  });
  const favHot = (h: HotItem) => favorite.mutate({
    kind: "hot", title: h.title, url: h.url,
    source: h.board === "baidu" ? "百度热搜" : "头条热榜", summary: "",
  });

  return (
    <div className="min-h-screen bg-[var(--bg)] text-[var(--text)]">
      <SafeAreaTopScrim backgroundColor="var(--bg)" />
      <main className="mx-auto w-full max-w-3xl px-4 pb-10">
        {/* 页签 */}
        <nav aria-label="新闻页签" className="flex items-end gap-5 border-b-2 border-[var(--text)] pt-4">
          {([
            ["headlines", "头条"],
            ["hot", "热榜"],
            ["favorites", `收藏${data && data.favorites.length ? ` ${data.favorites.length}` : ""}`],
          ] as [Tab, string][]).map(([key, label]) => (
            <button
              key={key}
              type="button"
              aria-pressed={tab === key}
              onClick={() => setTab(key)}
              className="font-headline pb-2 text-2xl font-black tracking-wide"
              style={{
                color: tab === key ? "var(--accent)" : "var(--dim)",
                boxShadow: tab === key ? "inset 0 -3px 0 var(--accent)" : "none",
              }}
            >
              {key === "favorites" ? `★ ${label.replace("收藏", "收藏")}` : label}
            </button>
          ))}
          <button
            type="button"
            aria-label="立即刷新"
            disabled={refresh.isPending}
            onClick={() => { manualRef.current = true; refresh.mutate(); }}
            className="ml-auto mb-2 rounded-full px-4 py-1.5 text-sm font-semibold text-[var(--on-accent)] disabled:opacity-50"
            style={{ background: "var(--accent)", minHeight: 36 }}
          >
            {refresh.isPending ? "刷新中…" : "↻ 刷新"}
          </button>
        </nav>

        {/* 状态行 */}
        <p className="flex flex-wrap items-center gap-x-2 gap-y-1 py-2.5 text-xs text-[var(--dim)]" role="status">
          <span className="live-dot inline-block h-2 w-2 rounded-full" style={{ background: "var(--ok)" }} />
          <span>打开刷新 · 在页每2分钟</span>
          <span>· 检 {fmtClock(data?.lastCheckedAt ?? null)}</span>
          <span>· 成 {fmtClock(data?.lastCompletedAt ?? null)}</span>
          <span>· 新增 {data?.lastNewCount ?? 0}</span>
          {data && <span>· 来源 {okSources}/{totalSources} 正常</span>}
          <button
            type="button"
            aria-expanded={showSources}
            onClick={() => setShowSources((v) => !v)}
            className="ml-auto font-medium underline underline-offset-2"
            style={{ color: "var(--accent)", minHeight: 32 }}
          >
            {showSources ? "收起来源状态" : "来源状态"}
          </button>
        </p>
        {data?.status.error && (
          <p className="pb-1 text-xs" style={{ color: "var(--accent)" }} role="alert">
            这次刷新没成功（{data.status.error}），以下为 {fmtClock(data.lastCompletedAt)} 的已存数据。
          </p>
        )}

        {showSources && data && (
          <section aria-label="来源状态" className="mb-4 rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface)] p-3">
            <ul className="divide-y divide-[var(--border)]">
              {data.sources.map((s) => (
                <li key={s.key} className="flex flex-wrap items-baseline gap-x-2 py-2 text-sm">
                  <span aria-hidden>{s.ok ? "🟢" : "🔴"}</span>
                  <span className="font-medium">{s.name}</span>
                  {s.ok ? (
                    <span className="text-[var(--dim)]">
                      {s.count} 条{s.latencyMs !== null ? ` · ${s.latencyMs}ms` : ""}
                      {s.succeededAt ? ` · 成功 ${fmtClock(s.succeededAt)}` : ""}
                    </span>
                  ) : (
                    <span className="text-[var(--dim)]">
                      {s.error ?? "抓取失败"}
                      {s.succeededAt ? ` · 上次成功 ${fmtAbsolute(s.succeededAt)}` : " · 尚未成功过"}
                    </span>
                  )}
                </li>
              ))}
            </ul>
            <p className="pt-2 text-xs text-[var(--dim)]">
              微博/知乎/B站/抖音热榜接口目前抓不到（403/401/空），如实标注，不拿假榜单充数；恢复后会自动出现。
            </p>
          </section>
        )}

        {news.isPending && (
          <div aria-label="正在读取头条" className="space-y-3 pt-2">
            <p className="text-sm text-[var(--dim)]">正在读取头条…</p>
            {[0, 1, 2, 3, 4].map((i) => (
              <div key={i} className="animate-pulse rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface)] p-4">
                <div className="h-3 w-24 rounded bg-[var(--border)]" />
                <div className="mt-3 h-5 w-full rounded bg-[var(--border)]" />
                <div className="mt-2 h-5 w-2/3 rounded bg-[var(--border)]" />
                <div className="mt-3 h-3 w-1/3 rounded bg-[var(--border)]" />
              </div>
            ))}
          </div>
        )}

        {news.isError && !data && (
          <div className="pt-10 text-center">
            <p className="text-base">头条没读出来，网络可能不稳。</p>
            <button
              type="button"
              onClick={() => news.refetch()}
              className="mt-4 rounded-full px-5 py-2 font-semibold text-[var(--on-accent)]"
              style={{ background: "var(--accent)", minHeight: 40 }}
            >
              重试
            </button>
          </div>
        )}

        {data && tab === "headlines" && (
          <>
            <div className="flex flex-wrap gap-2 pb-1 pt-1" role="group" aria-label="分类筛选">
              {CATEGORIES.map((c) => (
                <button
                  key={c}
                  type="button"
                  aria-pressed={category === c}
                  aria-label={c === "高价值" ? `高价值，共 ${highValueCount} 条` : c === "机会" ? `机会，共 ${opportunityCount} 条` : c}
                  onClick={() => setCategory(c)}
                  className="shrink-0 rounded-full border px-3.5 py-1.5 text-sm font-medium"
                  style={category === c
                    ? { background: "var(--accent)", color: "var(--on-accent)", borderColor: "var(--accent)", minHeight: 36 }
                    : c === "高价值" || c === "机会"
                      ? { background: "var(--gold-bg)", color: "var(--gold)", borderColor: "var(--gold)", fontWeight: 700, minHeight: 36 }
                      : { background: "var(--surface)", color: "var(--text)", borderColor: "var(--border)", minHeight: 36 }}
                >
                  {c === "高价值" ? `◆ 高价值 ${highValueCount}` : c === "机会" ? `◎ 机会 ${opportunityCount}` : c}
                </button>
              ))}
            </div>

            <input
              aria-label="搜索头条"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="搜标题、摘要或来源…"
              className="mt-2 w-full rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface)] px-3 py-2 text-sm outline-none"
              style={{ minHeight: 40 }}
            />

            {category === "与你相关" && (
              <p className="mt-3 rounded-[var(--radius)] px-3 py-2 text-xs leading-relaxed"
                style={{ background: "var(--gold-bg)", color: "var(--gold)" }}>
                按你的关注方向打标：{data.relatedKeywords.join("、")}。命中任一词即标「与你相关」并在此优先排列，其他新闻不隐藏，仍在「全部」里。
              </p>
            )}

            {category === "高价值" && (
              <p className="mt-3 rounded-[var(--radius)] px-3 py-2 text-xs leading-relaxed"
                style={{ background: "var(--gold-bg)", color: "var(--gold)" }}>
                只收影响力大、一旦发生就可能改变未来数周到数月走势的事件：国家级政策/监管转向、央行利率汇率与重大财政动作、地缘冲突/制裁/关税升级、A股系统性动荡、你的自选/持仓重大事项（按服务端关注名单配置）、AI能力跃迁、芯片算力管制、平台规则大变、产业拐点、金融黑天鹅。门槛高、宁缺毋滥：普通财报、常规数据、小产品更新、明星八卦、日常涨跌、传闻与只有预期没落地的消息都不进。卡片里的「为什么高价值」是规则判断（影响链+等级+周期），不是确定性预测，也不给买卖指令；事实以原文为准。
              </p>
            )}

            {category === "机会" && (
              <p className="mt-3 rounded-[var(--radius)] px-3 py-2 text-xs leading-relaxed"
                style={{ background: "var(--gold-bg)", color: "var(--gold)" }}>
                只收对你可行动的机会窗口：政策红利指向的行业方向、AI新工具/新模型的免费额度窗口、抖音/X等平台流量扶持与新功能红利、值得提前布局的选题风口、免费比赛/学生福利等可领取窗口、市场恐慌造成的优质资产错杀观察机会（只写观察条件，不给买卖指令）。普通优惠小福利归羊毛空间，不进这里凑数。每条写明「你可以做什么」和窗口期，截止时间来源有才写、没有写未公布，不编造。同一事件可以同时进「高价值」和「机会」，分别计数。
              </p>
            )}

            {pendingNew > 0 && (
              <button
                type="button"
                onClick={applyPending}
                className="mt-3 w-full rounded-full py-2.5 text-sm font-semibold text-[var(--on-accent)]"
                style={{ background: "var(--accent)", minHeight: 40 }}
              >
                有 {pendingNew} 条新头条，点这里看 ↑
              </button>
            )}

            {filtered.length === 0 ? (
              <p className="pt-10 text-center text-sm text-[var(--dim)]">
                {articles.length === 0
                  ? "暂时没有头条数据，点右上角刷新试试；来源状态里能看到每个来源的情况。"
                  : category === "高价值" && !query
                    ? "当前暂无达到高价值门槛的事件。宁缺毋滥，不拿普通新闻凑数；有够格的大事发生时会自动出现在这里。"
                    : category === "机会" && !query
                      ? "当前暂无达到门槛的机会窗口。普通小福利在羊毛空间，这里只等值得你行动的大窗口。"
                      : "这个分类/搜索下暂时没有，换个分类看看。"}
              </p>
            ) : (
              <ul className="mt-3 space-y-3">
                {filtered.map((a, idx) => {
                  const isOpen = expanded.has(a.id);
                  const when = a.publishedAt ?? a.firstSeenAt;
                  return (
                    <li key={a.id} className="rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface)] p-4">
                      <div className="flex flex-wrap items-center gap-2 text-xs">
                        <span className="rounded px-1.5 py-0.5 font-semibold text-[var(--on-accent)]"
                          style={{ background: "var(--accent)" }}>{a.source}</span>
                        <span className="text-[var(--dim)]">{a.category}</span>
                        {a.related && (
                          <span className="rounded px-1.5 py-0.5 font-medium"
                            style={{ background: "var(--gold-bg)", color: "var(--gold)" }}>
                            与你相关{a.relatedTerms ? ` · ${a.relatedTerms.split("、").slice(0, 3).join("、")}` : ""}
                          </span>
                        )}
                        {a.highValue && (
                          <span className="rounded px-1.5 py-0.5 font-bold"
                            style={{ background: "var(--gold)", color: "#fff" }}>
                            ◆ 高价值{a.hvLevel ? ` · ${a.hvLevel}` : ""}
                          </span>
                        )}
                        {a.opportunity && (
                          <span className="rounded px-1.5 py-0.5 font-bold"
                            style={{ background: "var(--ok)", color: "#fff" }}>
                            ◎ 机会
                          </span>
                        )}
                        <span className="ml-auto shrink-0 text-[var(--dim)]">
                          {fmtRelative(when, now)} · {fmtAbsolute(when)}
                          {a.publishedAt === null ? "（入库）" : ""}
                        </span>
                      </div>
                      <h2 className={`font-headline mt-2 font-bold leading-snug ${idx === 0 && category === "全部" && !query ? "text-2xl" : "text-lg"}`}>
                        <a href={a.url} target="_blank" rel="noreferrer">{a.title}</a>
                      </h2>
                      {a.summary && (
                        <p className={`mt-1.5 text-sm leading-relaxed text-[var(--dim)] ${isOpen ? "" : "line-clamp-3"}`}>
                          {a.summary}
                        </p>
                      )}
                      {isOpen && a.alsoSeen.length > 0 && (
                        <p className="mt-2 text-xs text-[var(--dim)]">
                          同事件另见：
                          {a.alsoSeen.map((s) => (
                            <a key={s.source} href={s.url} target="_blank" rel="noreferrer"
                              className="ml-2 underline underline-offset-2" style={{ color: "var(--accent)" }}>
                              {s.source}
                            </a>
                          ))}
                        </p>
                      )}
                      {(a.highValue || a.opportunity) && (
                        <div className="mt-3 rounded-[var(--radius)] px-3 py-2.5 text-sm leading-relaxed"
                          style={{ background: "var(--gold-bg)" }}>
                          {a.hvTypes && (
                            <p className="flex flex-wrap gap-1.5 pb-1.5">
                              {a.hvTypes.split("、").map((t) => (
                                <span key={t} className="rounded-full px-2 py-0.5 text-xs font-bold text-white"
                                  style={{ background: t === "机会" ? "var(--ok)" : t === "风险" ? "var(--accent)" : "var(--gold)" }}>
                                  {t}
                                </span>
                              ))}
                              {a.hvDomain && <span className="px-1 py-0.5 text-xs" style={{ color: "var(--gold)" }}>{a.hvDomain}</span>}
                            </p>
                          )}
                          {a.highValue && a.hvReason && (
                            <p style={{ color: "var(--text)" }}>
                              <strong>为什么高价值：</strong>{a.hvReason}
                              <span className="mt-1 block text-xs" style={{ color: "var(--gold)" }}>
                                影响等级 {a.hvLevel || "-"} · 影响周期 {a.hvHorizon || "-"} · 规则判断，非预测、无买卖指令
                              </span>
                            </p>
                          )}
                          {a.opportunity && a.oppAction && (
                            <p className={a.highValue ? "mt-2" : ""} style={{ color: "var(--text)" }}>
                              <strong>你可以做什么：</strong>{a.oppAction}
                              {a.oppWindow && (
                                <span className="mt-1 block text-xs" style={{ color: "var(--gold)" }}>{a.oppWindow}</span>
                              )}
                            </p>
                          )}
                          {!a.opportunity && a.highValue && a.hvAction && (
                            <p className="mt-2" style={{ color: "var(--text)" }}>
                              <strong>你可以做什么：</strong>{a.hvAction}
                            </p>
                          )}
                          {a.mergedCount !== undefined && a.mergedCount > 1 && (
                            <p className="mt-1.5 text-xs" style={{ color: "var(--gold)" }}>
                              同事件另有 {a.mergedCount - 1} 条跟进报道已合并，避免刷屏；事态升级时会重新判定。
                            </p>
                          )}
                        </div>
                      )}
                      <div className="mt-2 flex items-center gap-1">
                        {(a.summary.length > 0 || a.alsoSeen.length > 0) && (
                          <button type="button" aria-expanded={isOpen} onClick={() => toggleExpand(a.id)}
                            className="rounded-full px-3 py-1 text-sm font-medium" style={{ color: "var(--accent)", minHeight: 36 }}>
                            {isOpen ? "收起" : "阅读全文"}
                          </button>
                        )}
                        <a href={a.url} target="_blank" rel="noreferrer"
                          className="rounded-full px-3 py-1 text-sm font-medium leading-7" style={{ color: "var(--accent)", minHeight: 36 }}>
                          原站 ↗
                        </a>
                        <span className="ml-auto">
                          <StarButton
                            active={favUrls.has(a.url)}
                            label={favUrls.has(a.url) ? `取消收藏：${a.title}` : `收藏：${a.title}`}
                            disabled={favorite.isPending}
                            onClick={() => favArticle(a)}
                          />
                        </span>
                      </div>
                    </li>
                  );
                })}
              </ul>
            )}
            <p className="pt-4 text-center text-xs text-[var(--dim)]">
              标题与摘要均为来源原文，时间按北京时间（Asia/Shanghai）；同事件多家报道已合并，展开可见「另见」。
            </p>
          </>
        )}

        {data && tab === "hot" && (
          <>
            <div className="flex gap-2 pt-1 sm:hidden" role="group" aria-label="选择热榜">
              {([["baidu", "百度热搜"], ["toutiao", "头条热榜"]] as const).map(([key, label]) => (
                <button key={key} type="button" aria-pressed={board === key}
                  onClick={() => setBoard(key)}
                  className="flex-1 rounded-full border py-2 text-sm font-semibold"
                  style={board === key
                    ? { background: "var(--accent)", color: "var(--on-accent)", borderColor: "var(--accent)", minHeight: 40 }
                    : { background: "var(--surface)", borderColor: "var(--border)", minHeight: 40 }}>
                  {label}
                </button>
              ))}
            </div>
            <div className="mt-3 grid gap-4 sm:grid-cols-2">
              {(["baidu", "toutiao"] as const).map((b) => (
                <section key={b} aria-label={b === "baidu" ? "百度热搜" : "头条热榜"}
                  className={`${board === b ? "block" : "hidden"} sm:block rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface)] p-3`}>
                  <h2 className="font-headline text-lg font-black">
                    <span style={{ color: "var(--accent)" }}>{b === "baidu" ? "百度" : "头条"}</span>
                    {b === "baidu" ? "热搜" : "热榜"}
                    {hotByBoard[b][0] && (
                      <span className="ml-2 align-middle text-xs font-normal text-[var(--dim)]">
                        抓取 {fmtClock(hotByBoard[b][0].fetchedAt)}
                      </span>
                    )}
                  </h2>
                  {hotByBoard[b].length === 0 ? (
                    <p className="py-6 text-center text-sm text-[var(--dim)]">这个榜暂时没抓到，刷新或看来源状态。</p>
                  ) : (
                    <ol className="mt-1 divide-y divide-[var(--border)]">
                      {hotByBoard[b].map((h) => (
                        <li key={`${h.board}-${h.rank}`} className="flex items-center gap-2.5 py-2">
                          <span className="w-6 shrink-0 text-center font-headline text-base font-black"
                            style={{ color: h.rank > 0 && h.rank <= 3 ? "var(--accent)" : "var(--dim)" }}>
                            {h.rank === 0 ? "顶" : h.rank}
                          </span>
                          <a href={h.url} target="_blank" rel="noreferrer"
                            className="min-w-0 flex-1 text-[15px] leading-snug">
                            {h.title}
                            {h.tag && (
                              <span className="ml-1.5 rounded px-1 py-px align-middle text-[11px] font-semibold text-white"
                                style={{ background: h.tag === "新" ? "var(--ok)" : "var(--heat)" }}>
                                {h.tag}
                              </span>
                            )}
                            {h.bothBoards && (
                              <span className="ml-1.5 rounded px-1 py-px align-middle text-[11px] font-semibold"
                                style={{ background: "var(--gold-bg)", color: "var(--gold)" }}>
                                双榜在榜
                              </span>
                            )}
                          </a>
                          {h.heat && <span className="shrink-0 text-xs text-[var(--dim)]">{h.heat}</span>}
                          <StarButton
                            active={favUrls.has(h.url)}
                            label={favUrls.has(h.url) ? `取消收藏：${h.title}` : `收藏：${h.title}`}
                            disabled={favorite.isPending}
                            onClick={() => favHot(h)}
                          />
                        </li>
                      ))}
                    </ol>
                  )}
                </section>
              ))}
            </div>
            <p className="pt-4 text-center text-xs text-[var(--dim)]">
              百度榜接口不提供热度数值，只显示排名与来源标签；头条榜热度为来源原值。微博/知乎/B站/抖音榜暂抓不到，见来源状态。
            </p>
          </>
        )}

        {data && tab === "favorites" && (
          data.favorites.length === 0 ? (
            <p className="pt-12 text-center text-sm text-[var(--dim)]">
              还没有收藏。在头条或热榜里点 ☆，就会存到这里，原文链接一直保留。
            </p>
          ) : (
            <ul className="mt-3 space-y-3">
              {data.favorites.map((f) => (
                <li key={f.id} className="rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface)] p-4">
                  <div className="flex items-center gap-2 text-xs">
                    <span className="rounded px-1.5 py-0.5 font-semibold text-[var(--on-accent)]"
                      style={{ background: "var(--accent)" }}>{f.source}</span>
                    <span className="text-[var(--dim)]">{f.kind === "hot" ? "热榜" : "头条"}</span>
                    <span className="ml-auto text-[var(--dim)]">收藏于 {fmtAbsolute(f.createdAt)}</span>
                  </div>
                  <h2 className="font-headline mt-2 text-lg font-bold leading-snug">
                    <a href={f.url} target="_blank" rel="noreferrer">{f.title}</a>
                  </h2>
                  {f.summary && <p className="mt-1.5 line-clamp-3 text-sm leading-relaxed text-[var(--dim)]">{f.summary}</p>}
                  <div className="mt-2 flex items-center gap-1">
                    <a href={f.url} target="_blank" rel="noreferrer"
                      className="rounded-full px-3 py-1 text-sm font-medium leading-7" style={{ color: "var(--accent)", minHeight: 36 }}>
                      原站 ↗
                    </a>
                    <span className="ml-auto">
                      <StarButton
                        active
                        label={`取消收藏：${f.title}`}
                        disabled={favorite.isPending}
                        onClick={() => favorite.mutate({
                          kind: f.kind === "hot" ? "hot" : "article",
                          title: f.title, url: f.url, source: f.source, summary: f.summary,
                        })}
                      />
                    </span>
                  </div>
                </li>
              ))}
            </ul>
          )
        )}
      </main>
    </div>
  );
}
