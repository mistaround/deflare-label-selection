import React, { useState as state, useEffect, useRef } from "react";
import { createRoot } from "react-dom/client";
import {
  Aperture,
  FolderOpen,
  Plus,
  Download,
  SlidersHorizontal,
  Undo2,
  ChevronLeft,
  ChevronRight,
  Scan,
  Maximize,
  Check,
  X,
  Sun,
  HelpCircle,
  AlertTriangle,
  EyeOff,
  Focus,
} from "lucide-react";
import "./style.css";

const labels: Record<string, string> = {
  pending: "待审核",
  accepted: "保留",
  rejected: "拒绝",
  no_flare: "无光晕",
  uncertain: "存疑",
  invalid: "数据异常",
};
const names: Record<string, string> = {
  ...labels,
  error: "调用失败",
  unavailable: "指标未实现",
};
const colors = [
  "#98a2ae",
  "#43d9ad",
  "#ff797c",
  "#68afff",
  "#f8bf5c",
  "#bf98fa",
];
const keys = ["a", "d", "n", "s", "x"];
const icons = [Check, X, Sun, HelpCircle, AlertTriangle];
type Row = {
  id: number;
  path: string;
  target: string | null;
  candidates: { index: number; path: string | null; warning: string }[];
  selected: number | null;
  active?: number;
  warning: string;
  label: string;
  note: string;
  metric: any;
  vlm: any;
};
async function api(url: string, data?: any) {
  const res = await fetch(
    "/api/" + url,
    data === undefined
      ? {}
      : {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(data),
        },
  );
  if (!res.ok)
    throw Error(
      JSON.stringify(
        (await res.json().catch(() => ({}))).detail ||
          "请求失败，请检查路径和权限",
      ),
    );
  return res.json();
}
function src(r: Row, gt = false) {
  return "/api/image/" + r.id + "?gt=" + gt + (gt ? "&index=" + r.active : "");
}
const modes = ["双图", "滑动", "闪烁", "差分", "原图", "GT"];
function Viewer({ r, mode }: { r: Row; mode: number }) {
  const [zoom, Z] = state(1),
    [pan, P] = state([0, 0]),
    [split, S] = state(50),
    [flip, F] = state(false),
    [size, D] = state(""),
    [error, E] = state(false);
  const box = useRef<HTMLDivElement>(null);
  const m = r.target ? mode : 4;
  function reset() {
    P([0, 0]);
    Z(1);
  }
  useEffect(() => {
    reset();
    D("");
    E(false);
  }, [r.id]);
  useEffect(() => {
    function down(e: KeyboardEvent) {
      if (e.code === "Space" && e.target === document.body) {
        e.preventDefault();
        F(true);
      }
      if (e.key === "r" && e.target === document.body) reset();
    }
    function up() {
      F(false);
    }
    window.addEventListener("keydown", down);
    window.addEventListener("keyup", up);
    const t = m === 2 ? setInterval(() => F((f) => !f), 650) : undefined;
    return () => {
      window.removeEventListener("keydown", down);
      window.removeEventListener("keyup", up);
      clearInterval(t);
      F(false);
    };
  }, [m]);
  function img(gt: boolean) {
    return (
      <img
        key={src(r, gt)}
        draggable={false}
        onError={() => E(true)}
        onLoad={(e) => {
          if (!gt)
            D(
              e.currentTarget.naturalWidth +
                " × " +
                e.currentTarget.naturalHeight,
            );
        }}
        src={src(r, gt)}
        style={{
          transform:
            "translate(" + pan[0] + "px," + pan[1] + "px) scale(" + zoom + ")",
        }}
      />
    );
  }
  return (
    <>
      <div
        ref={box}
        className={"viewer m" + m}
        onWheel={(e) =>
          Z(Math.min(24, Math.max(0.25, zoom * Math.exp(-e.deltaY * 0.002))))
        }
        onDoubleClick={reset}
        onPointerDown={(e) => e.currentTarget.setPointerCapture(e.pointerId)}
        onPointerMove={(e) => {
          if (e.buttons === 1)
            P(([x, y]) => [x + e.movementX, y + e.movementY]);
        }}
      >
        {m === 0 ? (
          <>
            {[false, true].map((gt) => (
              <section key={String(gt)}>
                {img(flip ? !gt : gt)}
                <b>{gt !== flip ? "GT #" + r.active : "LQ"}</b>
              </section>
            ))}
          </>
        ) : (
          <section>
            {m === 1 || m === 3 ? (
              <>
                {img(true)}
                <div
                  className="overlay"
                  style={
                    m === 1
                      ? { clipPath: "inset(0 " + (100 - split) + "% 0 0)" }
                      : { mixBlendMode: "difference", background: "black" }
                  }
                >
                  {img(false)}
                </div>
                {m === 1 && <i style={{ left: split + "%" }} />}
              </>
            ) : (
              img(!!r.target && (m === 5) !== flip)
            )}
            <b>
              {m === 1
                ? "LQ  /  GT #" + r.active
                : m === 3
                  ? "DIFF"
                  : r.target && (m === 5) !== flip
                    ? "GT"
                    : "INPUT"}
            </b>
          </section>
        )}
        {error && <strong>图片读取失败</strong>}
      </div>
      {m === 1 && (
        <input
          type="range"
          value={split}
          onChange={(e) => S(+e.target.value)}
        />
      )}
      <div className="bar center">
        {size}{" "}
        <button onClick={reset}>
          <Scan />
          适应窗口
        </button>
        <button
          onClick={() => {
            const el = box.current!.querySelector("img")!;
            Z(
              Math.max(
                el.naturalWidth / el.width,
                el.naturalHeight / el.height,
              ),
            );
            P([0, 0]);
          }}
        >
          1:1
        </button>
        {Math.round(zoom * 100)}% · 滚轮缩放 / 拖动平移
      </div>
    </>
  );
}

function App() {
  const [info, I] = state<any>({ roots: [], datasets: [] }),
    [d, setD] = state(Number(localStorage.dataset) || 0),
    [rows, R] = state<Row[]>([]),
    [job, J] = state<any>(),
    [id, B] = state(0),
    [filter, H] = state("pending"),
    [pick, setPick] = state<{ id: number; index: number }>(),
    [mode, M] = state(0),
    [note, N] = state(""),
    [blind, L] = state(false),
    [page, G] = state(""),
    [msg, T] = state(""),
    [busy, W] = state(false);
  const [form, Q] = state({
      src: "",
      gts: [""],
      suffix: "",
      name: "",
      recursive: true,
    }),
    [dirs, Y] = state<string[]>([]),
    [field, K] = state("src"),
    [path, U] = state("");
  const [run, A] = state({
    stage: "metric",
    model: "",
    threshold: -2,
    max_gap: 3,
    prompt: "",
    resume: true,
    scope: "pending",
  });
  const [out, O] = state({ out: "", mode: "manifest", clean: "original" });

  const list = rows.filter(
    (x) =>
      filter === "all" ||
      filter === x.label ||
      (filter === "clean" &&
        (x.vlm?.decision || x.metric?.decision) === "no_flare") ||
      (filter === "warning" && x.warning) ||
      (filter === "winner" && x.vlm?.best_index != null) ||
      (filter === "empty" &&
        x.metric?.scores &&
        !x.metric.scores.some((v: any) => v.passed)) ||
      (filter === "conflict" &&
        x.metric?.best_index != null &&
        x.vlm &&
        x.metric.best_index !== x.vlm.best_index) ||
      (filter === "ai" &&
        ["error", "uncertain", "rejected"].includes(
          (x.vlm || x.metric)?.decision,
        )),
  );
  const index = Math.max(
      0,
      list.findIndex((x) => x.id === id),
    ),
    row = list[index];
  const [reveal, setReveal] = state(false);
  const excluded = new Set<number>(
    (row?.metric?.scores || [])
      .filter((s: any) => !s.passed)
      .map((s: any) => s.index),
  );
  const visible = (x: Row["candidates"][number]) =>
    blind || reveal || !excluded.has(x.index) || row?.selected === x.index;
  const valid = row?.candidates.filter((x) => !x.warning && visible(x)) || [];
  const active =
    (pick && pick.id === row?.id && valid.some((x) => x.index === pick.index)
      ? pick.index
      : undefined) ??
    row?.selected ??
    (!blind ? (row?.vlm?.best_index ?? row?.metric?.best_index) : null) ??
    valid[0]?.index;
  const current = valid.find((x) => x.index === active);
  const r = row && { ...row, active, target: current?.path ?? null };
  function switchGt(offset: number) {
    if (valid.length)
      setPick({
        id: r.id,
        index:
          valid[
            (valid.findIndex((x) => x.index === active) +
              offset +
              valid.length) %
              valid.length
          ].index,
      });
  }
  useEffect(() => {
    setPick(undefined);
    setReveal(false);
  }, [row?.id, blind]);

  useEffect(() => {
    document
      .querySelector(".candidates .chosen")
      ?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [row?.id, active]);
  const measured = rows.filter(
    (x) =>
      x.metric?.scores?.length &&
      (run.scope === "all" ||
        x.label === (run.scope === "review" ? "uncertain" : "pending")),
  );
  const preview = measured.map(
    (x) =>
      x.metric.scores.filter(
        (s: any) => s.score >= run.threshold && s.gap <= run.max_gap,
      ).length,
  );
  const pending = rows.filter((x) => x.label === "pending").length;
  async function act(fn: () => Promise<void>) {
    if (busy) return;
    W(true);
    T("");
    try {
      await fn();
    } catch (e) {
      T(String(e));
    } finally {
      W(false);
    }
  }
  function modal(p: string) {
    G(p);
    T("");
    Y([]);
    U("");
  }
  async function init(selected = d) {
    const a = await api("info");
    I(a);
    A((v) => ({ ...v, model: v.model || a.model }));
    setD(
      a.datasets.find((x: any) => x.id === selected)?.id ||
        a.datasets[0]?.id ||
        0,
    );
  }
  useEffect(() => {
    act(() => init());
  }, []);
  async function refresh(datasetId = d) {
    const a = await api("list/" + datasetId);
    if (+localStorage.dataset === datasetId) {
      R(a.rows);
      J(a.job);
    }
  }
  useEffect(() => {
    localStorage.dataset = String(d);
    R([]);
    B(0);
    H("pending");
    J(null);
    if (d) refresh().catch((e) => T(String(e)));
  }, [d]);
  useEffect(() => {
    if (job?.running) {
      const t = setTimeout(async () => {
        try {
          const status = await api("status/" + d);
          if (+localStorage.dataset !== d) return;
          if (status?.running) J(status);
          else await refresh();
        } catch (e) {
          T(String(e));
        }
      }, 1800);
      return () => clearTimeout(t);
    }
  }, [job, d]);
  useEffect(() => {
    N(r?.note || "");
    if (list[index + 1]) new Image().src = src(list[index + 1]);
  }, [r?.id, r?.note]);
  function choose(label: string) {
    if (!r || (label === "accepted" && !current)) return;
    act(async () => {
      await api(
        "label/" +
          r.id +
          "?" +
          new URLSearchParams({
            label,
            ...(label === "accepted" ? { selected: String(active) } : {}),
          }),
        {
          note,
        },
      );
      B(list[index + 1]?.id || list[index - 1]?.id || r.id);
      R((prev) =>
        prev.map((x) =>
          x.id === r.id
            ? {
                ...x,
                label,
                note,
                selected: label === "accepted" ? active : null,
              }
            : x,
        ),
      );
    });
  }
  function undo() {
    act(async () => {
      const item = await api("undo/" + d, {});
      await refresh();
      H("all");
      B(item);
    });
  }
  function nav(n: number) {
    if (list[index + n]) B(list[index + n].id);
  }
  useEffect(() => {
    function key(e: KeyboardEvent) {
      if (
        page ||
        e.repeat ||
        !d ||
        ["INPUT", "TEXTAREA", "SELECT"].includes(
          (e.target as HTMLElement).tagName,
        )
      )
        return;
      const k = e.key.toLowerCase();
      if (e.ctrlKey && k === "z") {
        e.preventDefault();
        undo();
        return;
      }
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      if (k === "[") switchGt(-1);
      if (k === "]") switchGt(1);
      if (keys.includes(k)) choose(Object.keys(labels)[keys.indexOf(k) + 1]);
      if (k === "arrowright") nav(1);
      if (k === "arrowleft") nav(-1);
      if (/^[1-6]$/.test(k)) M(+k - 1);
    }
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  });
  function browse(f: string, p: string) {
    act(async () => {
      const a = await api("dirs?path=" + encodeURIComponent(p));
      K(f);
      U(p);
      Y(a);
    });
  }
  function changePath(k: string, path: string) {
    if (k === "src") Q({ ...form, src: path });
    else Q({ ...form, gts: form.gts.map((x, i) => (i === +k ? path : x)) });
  }
  function pathInput(k: string, name: string) {
    const val = k === "out" ? out.out : k === "src" ? form.src : form.gts[+k];
    return (
      <label>
        {name}
        <div className="bar">
          <input
            value={val}
            placeholder={info.roots[0] + "/…"}
            onChange={(e) =>
              k === "out"
                ? O({ ...out, out: e.target.value })
                : changePath(k, e.target.value)
            }
          />
          <button onClick={() => browse(k, info.roots[0])}>
            <FolderOpen />
          </button>
        </div>
      </label>
    );
  }
  function scan(save: boolean) {
    act(async () => {
      if (form.gts.length > 1 && form.gts.some((v) => !v))
        throw Error("请填写或移除空白 GT 目录");
      const a = await api("import", {
        ...form,
        gts: form.gts.filter(Boolean),
        save,
      });
      if (save) {
        await init(a.id);
        modal("");
      } else
        T(
          "共 " +
            a.total +
            " 张 · " +
            Object.entries({ ...a.counts, ...a.candidates })
              .map(([k, v]) => k + " " + v)
              .join(" / "),
        );
    });
  }
  const begin = Math.max(0, index - 4);
  return (
    <>
      <header className="bar">
        <Aperture className="logo" />
        <strong>Deflare</strong>
        <small>GT 筛选台</small>
        <span className="line" />
        <select
          disabled={!d || busy}
          value={d}
          onChange={(e) => setD(+e.target.value)}
        >
          {!d && <option>未选择数据集</option>}
          {info.datasets.map((x: any) => (
            <option value={x.id} key={x.id}>
              {x.name} · #{x.id}
            </option>
          ))}
        </select>
        <button onClick={() => modal("导入数据集")}>
          <Plus />
          导入
        </button>
        <em />
        <button disabled={!d} onClick={() => modal("自动筛选")}>
          <SlidersHorizontal />
          {job?.running ? job.done + " / " + job.total : "自动筛选"}
        </button>
        <button
          className="primary"
          disabled={!d}
          onClick={() => modal("导出结果")}
        >
          <Download />
          导出
        </button>
      </header>
      <main>
        <aside>
          <h4>审核进度</h4>
          <strong>
            {rows.length - pending} <small>/ {rows.length}</small>
          </strong>
          <progress value={rows.length - pending} max={rows.length || 1} />
          {Object.entries({
            all: "全部样本",
            ...labels,
            warning: "配对提醒",
            clean: "建议无光晕",
            winner: "VLM 已选优",
            empty: "初筛无入围",
            ai: "AI 待复核",
            conflict: "意见冲突",
          }).map(([k, v], i) => (
            <button
              key={k}
              className={filter === k ? "active" : ""}
              onClick={() => {
                H(k);
                B(0);
              }}
            >
              <span style={{ color: colors[i - 1] || "#737e8b" }}>●</span>
              {v}
              <em />
              {i <= 6
                ? i
                  ? rows.filter((x) => x.label === k).length
                  : rows.length
                : ""}
            </button>
          ))}
          <h4>附近样本</h4>
          <div className="strip">
            {list.slice(begin, begin + 12).map((x) => (
              <button
                key={x.id}
                title={x.path}
                className={r?.id === x.id ? "picked" : ""}
                onClick={() => B(x.id)}
              >
                <img src={src(x) + "&thumb=true"} />
              </button>
            ))}
          </div>
        </aside>
        <article>
          <div className="bar modes">
            {modes.map((v, i) => (
              <button
                onMouseUp={(e) => e.currentTarget.blur()}
                key={v}
                className={mode === i ? "active" : ""}
                onClick={() => M(i)}
              >
                {v}
              </button>
            ))}
            <em />
            <button
              onClick={() =>
                document.fullscreenElement
                  ? document.exitFullscreen()
                  : document.documentElement.requestFullscreen()
              }
            >
              <Maximize />
            </button>
          </div>
          {r ? (
            <>
              <div className="candidates">
                {!blind && excluded.size > 0 && (
                  <button onClick={() => setReveal(!reveal)}>
                    {reveal ? "收起淘汰项" : "查看淘汰项 " + excluded.size}
                  </button>
                )}
                {r.candidates.filter(visible).map((c) => {
                  const score = r.metric?.scores?.find(
                    (s: any) => s.index === c.index,
                  );
                  return (
                    <button
                      key={c.index}
                      disabled={!!c.warning}
                      title={c.path || c.warning}
                      className={c.index === active ? "chosen" : ""}
                      onClick={() => setPick({ id: r.id, index: c.index })}
                    >
                      {!c.warning && (
                        <img
                          src={
                            src({ ...r, active: c.index }, true) + "&thumb=true"
                          }
                        />
                      )}
                      <span>
                        GT #{c.index} {r.selected === c.index ? "✓" : ""}
                        {!blind && r.vlm?.best_index === c.index && <b> VLM</b>}
                        <small>
                          {c.warning ||
                            (!blind && score
                              ? (score.passed ? "入围 " : "淘汰 ") +
                                score.score.toFixed(4)
                              : "")}
                        </small>
                      </span>
                    </button>
                  );
                })}
              </div>
              <Viewer r={r} mode={mode} />
              <div className="bar center">
                <button onClick={() => nav(-1)}>
                  <ChevronLeft />
                </button>
                {index + 1} / {list.length}
                <button onClick={() => nav(1)}>
                  <ChevronRight />
                </button>
                <button onClick={undo}>
                  <Undo2 />
                  撤销
                </button>
              </div>
            </>
          ) : (
            <div className="empty">
              <Focus />
              <h2>{d ? "当前队列为空" : "导入第一组图像"}</h2>
              <p>
                {d
                  ? "切换队列，查看其他样本"
                  : "选择 Linux 服务器目录，开始配对与审核"}
              </p>
              <button
                className="primary"
                onClick={() => (d ? H("all") : modal("导入数据集"))}
              >
                {d ? "全部样本" : "选择数据目录"}
              </button>
            </div>
          )}
          <footer>
            {keys.map((k, i) => {
              const Icon = icons[i],
                key = Object.keys(labels)[i + 1];
              return (
                <button
                  key={k}
                  style={{ color: colors[i + 1] }}
                  disabled={!r || busy || (!r.target && i === 0)}
                  onClick={() => choose(key)}
                >
                  <Icon />
                  {i === 0 && r?.target
                    ? "选 #" + active
                    : i === 1
                      ? "全拒"
                      : labels[key]}
                  <kbd>{k.toUpperCase()}</kbd>
                </button>
              );
            })}
          </footer>
        </article>
        <aside>
          <h4>样本信息</h4>
          <strong>{r?.path || "未选择"}</strong>
          <p>{r && labels[r.label]}</p>
          <div className="warn">{r?.warning}</div>
          <hr />
          <div className="bar">
            <h4>机器建议</h4>
            <em />
            <button
              title="盲审"
              className={blind ? "active" : ""}
              onClick={() => L(!blind)}
            >
              <EyeOff />
            </button>
          </div>
          {blind
            ? "盲审中"
            : [
                ["指标", r?.metric],
                ["VLM", r?.vlm],
              ].map(([name, x]) => (
                <div className="card" key={name}>
                  {name}　{names[x?.decision] || "未运行"}
                  <p>{x?.reason || x?.error}</p>
                  {x?.best_index != null && <strong>GT #{x.best_index}</strong>}
                  {x?.scores?.map((s: any) => (
                    <p key={s.index}>
                      #{s.index}　Δ {s.delta.toFixed(4)}
                      <br />
                      偏差 {s.mae.toFixed(4)} · 落后 {s.gap.toFixed(4)}
                    </p>
                  ))}
                </div>
              ))}
          <h4>审核备注</h4>
          <textarea
            placeholder="随分类保存"
            disabled={!r}
            value={note}
            onChange={(e) => N(e.target.value)}
          />
          {["光晕残留", "光源受损", "偏色", "伪影", "内容损伤"].map((t) => (
            <button
              key={t}
              className="tag"
              disabled={!r}
              onClick={() => N(note + " " + t)}
            >
              {t}
            </button>
          ))}
          <p>
            [ ] 切换 GT · ← → 切换 LQ · Ctrl Z 撤销
            <br />
            1–6 切换视图 · R 重置
          </p>
        </aside>
      </main>
      {!page && msg && (
        <button className="toast" onClick={() => T("")}>
          {msg} ×
        </button>
      )}
      {page && (
        <div className="shade">
          <section className="dialog">
            <div className="bar">
              <h2>{page}</h2>
              <em />
              <button disabled={busy} onClick={() => modal("")}>
                <X />
              </button>
            </div>
            {path ? (
              <>
                <p>{path}</p>
                {info.roots.map((p: string) => (
                  <button key={p} onClick={() => browse(field, p)}>
                    {p}
                  </button>
                ))}
                <div className="dirs">
                  {dirs.map((p) => (
                    <button key={p} onClick={() => browse(field, p)}>
                      <FolderOpen />
                      {p.split("/").pop()}
                    </button>
                  ))}
                </div>
                <button
                  className="primary"
                  onClick={() => {
                    field === "out"
                      ? O({ ...out, out: path })
                      : changePath(field, path);
                    U("");
                  }}
                >
                  使用此目录
                </button>
                <button onClick={() => U("")}>返回</button>
              </>
            ) : page === "导入数据集" ? (
              <>
                <label>
                  数据集名称
                  <input
                    value={form.name}
                    onChange={(e) => Q({ ...form, name: e.target.value })}
                    placeholder="默认使用目录名"
                  />
                </label>
                {pathInput("src", "原图目录")}
                {form.gts.map((_, i) => (
                  <div className="bar gtpath" key={i}>
                    {pathInput(String(i), "GT #" + i + " 目录")}
                    {form.gts.length > 1 && (
                      <button
                        onClick={() =>
                          Q({
                            ...form,
                            gts: form.gts.filter((_, n) => i !== n),
                          })
                        }
                      >
                        <X />
                      </button>
                    )}
                  </div>
                ))}
                <button onClick={() => Q({ ...form, gts: [...form.gts, ""] })}>
                  <Plus />
                  添加候选目录
                </button>
                <p>
                  按目录顺序编号，从 0 开始。按相对路径匹配，缺图不改变编号。
                </p>
                <label>
                  GT 文件名后缀
                  <input
                    value={form.suffix}
                    onChange={(e) => Q({ ...form, suffix: e.target.value })}
                    placeholder="如 _gt，默认同相对路径同名"
                  />
                </label>
                <label>
                  <input
                    type="checkbox"
                    checked={form.recursive}
                    onChange={() => Q({ ...form, recursive: !form.recursive })}
                  />{" "}
                  递归子目录
                </label>
                <button disabled={busy} onClick={() => scan(false)}>
                  扫描预览
                </button>{" "}
                <button
                  className="primary"
                  disabled={busy}
                  onClick={() => scan(true)}
                >
                  确认导入
                </button>
              </>
            ) : page === "自动筛选" ? (
              <>
                <label>
                  筛选阶段
                  <select
                    value={run.stage}
                    onChange={(e) => A({ ...run, stage: e.target.value })}
                  >
                    <option value="metric">指标初筛</option>
                    <option value="vlm">VLM 精筛</option>
                    <option value="both">指标 → VLM</option>
                  </select>
                </label>
                <label>
                  范围
                  <select
                    value={run.scope}
                    onChange={(e) => A({ ...run, scope: e.target.value })}
                  >
                    <option value="pending">待审核</option>
                    <option value="review">存疑</option>
                    <option value="all">全部</option>
                  </select>
                </label>
                {run.stage !== "vlm" && (
                  <>
                    <p>
                      实验基线 · 得分 = LQ 与 GT 的高亮强度差 − RGB
                      平均绝对误差。默认不淘汰，建议先观察分布。
                    </p>
                    <label>
                      最低得分（−2 关闭）
                      <input
                        type="number"
                        min="-2"
                        max="1"
                        step="0.001"
                        defaultValue={run.threshold}
                        onChange={(e) =>
                          A({
                            ...run,
                            threshold:
                              e.target.value === "" ? -2 : +e.target.value,
                          })
                        }
                      />
                    </label>
                    <label>
                      允许落后本组最高分（3 关闭）
                      <input
                        type="number"
                        min="0"
                        max="3"
                        step="0.001"
                        defaultValue={run.max_gap}
                        onChange={(e) =>
                          A({
                            ...run,
                            max_gap:
                              e.target.value === "" ? 3 : +e.target.value,
                          })
                        }
                      />
                    </label>
                    {preview.length > 0 && (
                      <p>
                        按已有分数预估 · {preview.length} 组，入围{" "}
                        {preview.reduce((a, b) => a + b, 0)} 张，全部淘汰{" "}
                        {preview.filter((n) => n === 0).length} 组
                      </p>
                    )}
                  </>
                )}
                {run.stage !== "metric" && (
                  <>
                    <p>
                      图像将发送至 {info.endpoint || "未配置的 VLM_BASE_URL"}
                      。每组一次发送 LQ 和全部入围 GT。单独跑 VLM
                      会沿用已有初筛，未初筛时使用全部有效候选。
                    </p>
                    <details>
                      <summary>查看选优提示词</summary>
                      <p className="prompt">{info.prompt}</p>
                    </details>
                    <label>
                      模型
                      <input
                        value={run.model}
                        onChange={(e) => A({ ...run, model: e.target.value })}
                      />
                    </label>
                    <label>
                      补充提示词
                      <textarea
                        value={run.prompt}
                        onChange={(e) => A({ ...run, prompt: e.target.value })}
                      />
                    </label>
                  </>
                )}
                <label>
                  <input
                    type="checkbox"
                    checked={run.resume}
                    onChange={() => A({ ...run, resume: !run.resume })}
                  />{" "}
                  跳过相同配置已完成项，重试失败项
                </label>
                {job && (
                  <p>
                    {job.failure ||
                      (job.stop
                        ? "停止请求已提交"
                        : job.running
                          ? "运行中"
                          : "已结束")}{" "}
                    · {job.done} / {job.total} · 失败 {job.errors}
                  </p>
                )}
                <button
                  className="primary"
                  disabled={busy}
                  onClick={() =>
                    act(async () => {
                      await api((job?.running ? "stop/" : "run/") + d, run);
                      await refresh();
                    })
                  }
                >
                  {job?.running ? "停止" : "开始筛选"}
                </button>
              </>
            ) : (
              <>
                {pathInput("out", "输出目录")}
                <label>
                  导出方式
                  <select
                    value={out.mode}
                    onChange={(e) => O({ ...out, mode: e.target.value })}
                  >
                    <option value="manifest">仅清单</option>
                    <option value="copy">复制图片</option>
                    <option value="link">软链接</option>
                  </select>
                </label>
                <label>
                  无光晕样本
                  <select
                    value={out.clean}
                    onChange={(e) => O({ ...out, clean: e.target.value })}
                  >
                    <option value="original">仅原图</option>
                    <option value="pair">仅单候选时保留配对</option>
                    <option value="identity">原图同时作为 GT</option>
                  </select>
                </label>
                <p>
                  所有记录写入清单，待审核样本不导出图片。每次创建独立目录。
                </p>
                <button
                  className="primary"
                  disabled={busy}
                  onClick={() =>
                    act(async () =>
                      T("已导出 " + (await api("export/" + d, out))),
                    )
                  }
                >
                  导出结果
                </button>
              </>
            )}
            <p>{busy ? "处理中…" : msg}</p>
          </section>
        </div>
      )}
    </>
  );
}
createRoot(document.getElementById("root")!).render(<App />);
