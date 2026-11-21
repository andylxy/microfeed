/**
 * Pi 笔记写作编辑器（ADR-0085）：1:1 移植 talorys `WriterEditor.tsx`（b6c5d3e）。
 *
 * 实现保持 talorys 的核心机制：透明 textarea 覆盖在同字体的语法高亮镜像层上，
 * Markdown 仍是纯文本，但标记变淡、标题/粗斜体就地着色、已完成任务划线。
 * focus mode 只淡化当前段落之外的行。快捷键与任务切换逐项照 talorys 实现：
 * Cmd/Ctrl+Enter 切任务、Cmd/Ctrl+B/I 加粗斜体、Tab 缩进、Enter 续列表、点 [ ] 切换。
 *
 * 样式用项目 Tailwind token（text-muted-foreground / text-primary 等）替代 talorys
 * 的 w-* 自定义变量，行为与可访问性语义保持一致。fenced code 块内不解释任务。
 */

import {forwardRef, useImperativeHandle, useMemo, useRef, useState} from "react";

import {cn} from "@/lib/utils";

export type PiWriterHandle = {
  focus: () => void;
  toggleTaskAtCursor: () => void;
  insertTask: () => void;
};

const TASK_RE = /^(\s*(?:[-*+]|\d+[.)])\s+)\[([ xX])\](\s|$)/;
const LIST_RE = /^(\s*)([-*+]|(\d+)([.)]))(\s+)(\[[ xX]\]\s+)?/;
const FENCE_LINE = /^(\s*)(`{3,}|~{3,})(.*)$/;

function fencedLines(lines: string[]): boolean[] {
  let marker: {char: string; len: number} | null = null;
  return lines.map((line) => {
    const match = FENCE_LINE.exec(line);
    const fence = match?.[2];
    const rest = match?.[3] ?? "";
    if (marker) {
      const closes =
        fence !== undefined &&
        fence.charAt(0) === marker.char &&
        fence.length >= marker.len &&
        rest.trim() === "";
      if (closes) marker = null;
      return true;
    }
    if (fence !== undefined) {
      marker = {char: fence.charAt(0), len: fence.length};
      return true;
    }
    return false;
  });
}

/** 翻转指定 0-based 行的任务勾选；fenced code 内不改。纯函数，供预览任务勾选复用。 */
export function toggleTaskLine(text: string, line: number): string {
  const lines = text.split("\n");
  const cur = lines[line] ?? "";
  const m = TASK_RE.exec(cur);
  if (!m || fencedLines(lines)[line]) return text;
  const idx = (m[1] ?? "").length + 1;
  lines[line] = cur.slice(0, idx) + (m[2] === " " ? "x" : " ") + cur.slice(idx + 1);
  return lines.join("\n");
}

/** 任务统计：整段正文里 done/total，fenced code 内不计。纯函数。 */
export function taskStats(text: string): {done: number; total: number} {
  let done = 0;
  let total = 0;
  const lines = text.split("\n");
  const fenced = fencedLines(lines);
  for (const [i, line] of lines.entries()) {
    const m = fenced[i] ? null : TASK_RE.exec(line);
    if (m) {
      total++;
      if (m[2] !== " ") done++;
    }
  }
  return {done, total};
}

// ---------- 语法高亮 ----------

const MARK = "text-muted-foreground/70";
const CODE = "font-mono text-[0.92em]";
const LINK = "text-primary underline underline-offset-2";
const TAG = "text-violet-500 dark:text-violet-400";
const HEADING = "font-semibold text-foreground";

function inline(text: string, keyBase: string): React.ReactNode[] {
  const out: React.ReactNode[] = [];
  const re = /(`[^`]+`)|(\*\*[^*]+\*\*|__[^_]+__)|(\*[^*\s][^*]*\*|_[^_\s][^_]*_)|(~~[^~]+~~)|(\[[^\]]*\]\([^)]*\))|(https?:\/\/\S+)|(#[A-Za-z][\w-]*)/g;
  let last = 0;
  let i = 0;
  for (let m = re.exec(text); m; m = re.exec(text)) {
    if (m.index > last) out.push(text.slice(last, m.index));
    const s = m[0];
    const k = `${keyBase}-${i++}`;
    if (m[1]) out.push(<span key={k} className={CODE}><span className={MARK}>{s.slice(0, 1)}</span>{s.slice(1, -1)}<span className={MARK}>{s.slice(-1)}</span></span>);
    else if (m[2]) out.push(<strong key={k}><span className={MARK}>{s.slice(0, 2)}</span>{s.slice(2, -2)}<span className={MARK}>{s.slice(-2)}</span></strong>);
    else if (m[3]) out.push(<em key={k}><span className={MARK}>{s[0]}</span>{s.slice(1, -1)}<span className={MARK}>{s.slice(-1)}</span></em>);
    else if (m[4]) out.push(<span key={k} className="line-through"><span className={MARK}>~~</span>{s.slice(2, -2)}<span className={MARK}>~~</span></span>);
    else if (m[5]) {
      const close = s.indexOf("](");
      out.push(<span key={k}><span className={MARK}>[</span><span className={LINK}>{s.slice(1, close)}</span><span className={MARK}>{s.slice(close)}</span></span>);
    } else if (m[6]) out.push(<span key={k} className={LINK}>{s}</span>);
    else out.push(<span key={k} className={TAG}>{s}</span>);
    last = m.index + s.length;
  }
  if (last < text.length) out.push(text.slice(last));
  return out;
}

function highlightLine(line: string, inFence: boolean, key: string): React.ReactNode {
  if (inFence) return <span className={CODE}>{line}</span>;
  const h = /^(#{1,6}\s+)(.*)$/.exec(line);
  if (h) return <span className={HEADING}><span className={MARK}>{h[1]}</span>{inline(h[2] ?? "", key)}</span>;
  if (/^\s*([-*_])(\s*\1){2,}\s*$/.test(line)) return <span className={MARK}>{line}</span>;
  const q = /^(\s*>\s?)(.*)$/.exec(line);
  if (q) return <span className="italic text-muted-foreground"><span className={MARK}>{q[1]}</span>{inline(q[2] ?? "", key)}</span>;
  const t = TASK_RE.exec(line);
  if (t) {
    const done = t[2] !== " ";
    const rest = line.slice(t[0].length);
    return (
      <span className={cn(done && "text-muted-foreground")}>
        <span className={MARK}>{t[1]}</span>
        <span className={cn("rounded border border-border px-0.5", done && "bg-primary/15 text-primary")}>[{t[2]}]</span>
        {t[3]}
        <span className={cn(done && "line-through")}>{inline(rest, key)}</span>
      </span>
    );
  }
  const l = /^(\s*(?:[-*+]|\d+[.)])\s+)(.*)$/.exec(line);
  if (l) return <><span className="text-primary">{l[1]}</span>{inline(l[2] ?? "", key)}</>;
  return inline(line, key);
}

/** 光标所在段落（空行分隔块）的行区间。 */
function blockRange(lines: string[], cur: number): [number, number] {
  if (!lines[cur]?.trim()) return [cur, cur];
  let a = cur;
  let b = cur;
  while (a > 0 && lines[a - 1]?.trim()) a--;
  while (b < lines.length - 1 && lines[b + 1]?.trim()) b++;
  return [a, b];
}

interface Props {
  value: string;
  onChange: (v: string) => void;
  focusMode?: boolean;
  placeholder?: string;
  "aria-label"?: string;
}

export const PiWriterEditor = forwardRef<PiWriterHandle, Props>(function PiWriterEditor(
  {value, onChange, focusMode, placeholder, ...rest}, ref,
) {
  const ta = useRef<HTMLTextAreaElement>(null);
  const [cursor, setCursor] = useState(0);
  const lines = useMemo(() => value.split("\n"), [value]);
  const fenced = useMemo(() => fencedLines(lines), [lines]);
  const cursorLine = useMemo(() => value.slice(0, cursor).split("\n").length - 1, [value, cursor]);
  const [focusA, focusB] = focusMode ? blockRange(lines, cursorLine) : [-1, -1];

  /** 经 execCommand 替换以保住原生 undo。 */
  const replace = (start: number, end: number, text: string, caret?: number) => {
    const el = ta.current;
    if (!el) return;
    el.focus();
    el.setSelectionRange(start, end);
    if (!document.execCommand("insertText", false, text)) {
      onChange(el.value.slice(0, start) + text + el.value.slice(end));
    }
    const pos = caret ?? start + text.length;
    el.setSelectionRange(pos, pos);
    setCursor(pos);
  };

  const lineBounds = (pos: number) => {
    const start = value.lastIndexOf("\n", pos - 1) + 1;
    const nl = value.indexOf("\n", pos);
    return [start, nl === -1 ? value.length : nl] as const;
  };

  const toggleTaskAt = (pos: number) => {
    const lineIndex = value.slice(0, pos).split("\n").length - 1;
    if (fencedLines(value.split("\n"))[lineIndex]) return;
    const [s, e] = lineBounds(pos);
    const line = value.slice(s, e);
    const m = TASK_RE.exec(line);
    const keep = ta.current?.selectionStart ?? pos;
    if (m) {
      const i = s + (m[1] ?? "").length + 1;
      replace(i, i + 1, m[2] === " " ? "x" : " ", keep);
    } else {
      const l = /^(\s*)(?:[-*+]\s+)?/.exec(line);
      const ins = `${l?.[1] ?? ""}- [ ] `;
      replace(s, s + (l?.[0].length ?? 0), ins, keep - (l?.[0].length ?? 0) + ins.length);
    }
  };

  useImperativeHandle(ref, () => ({
    focus: () => ta.current?.focus(),
    toggleTaskAtCursor: () => toggleTaskAt(ta.current?.selectionStart ?? value.length),
    insertTask: () => {
      const pos = ta.current?.selectionStart ?? value.length;
      const [s, e] = lineBounds(pos);
      if (!value.slice(s, e).trim()) replace(s, e, "- [ ] ");
      else replace(e, e, "\n- [ ] ");
    },
  }));

  const onKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    const el = e.currentTarget;
    const {selectionStart: ss, selectionEnd: se} = el;
    if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
      e.preventDefault();
      toggleTaskAt(ss);
      return;
    }
    if ((e.metaKey || e.ctrlKey) && !e.shiftKey && (e.key === "b" || e.key === "i")) {
      e.preventDefault();
      const mark = e.key === "b" ? "**" : "_";
      const sel = value.slice(ss, se);
      replace(ss, se, `${mark}${sel}${mark}`, sel ? ss + sel.length + mark.length * 2 : ss + mark.length);
      return;
    }
    if (e.key === "Tab") {
      e.preventDefault();
      const [s] = lineBounds(ss);
      if (e.shiftKey) {
        const lead = /^ {1,2}/.exec(value.slice(s))?.[0].length ?? 0;
        if (lead) replace(s, s + lead, "", Math.max(s, ss - lead));
      } else if (LIST_RE.test(value.slice(s, lineBounds(ss)[1]))) {
        replace(s, s, "  ", ss + 2);
      } else {
        replace(ss, se, "  ");
      }
      return;
    }
    if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing && ss === se) {
      const [s, end] = lineBounds(ss);
      const line = value.slice(s, end);
      const m = LIST_RE.exec(line);
      if (!m || ss < s + m[0].length) return;
      e.preventDefault();
      if (!line.slice(m[0].length).trim()) {
        replace(s, end, "");
        return;
      }
      const num = m[3] ? `${Number(m[3]) + 1}${m[4]}` : m[2];
      replace(ss, ss, `\n${m[1]}${num}${m[5]}${m[6] ? "[ ] " : ""}`);
    }
  };

  const onClickBox = (e: React.MouseEvent<HTMLTextAreaElement>) => {
    const el = e.currentTarget;
    if (el.selectionStart !== el.selectionEnd) return;
    const pos = el.selectionStart;
    const [s, end] = lineBounds(pos);
    const m = TASK_RE.exec(value.slice(s, end));
    if (!m) return;
    const boxStart = s + (m[1] ?? "").length;
    if (pos >= boxStart && pos <= boxStart + 3) toggleTaskAt(pos);
  };

  return (
    <div className="relative grid">
      <div aria-hidden className="pointer-events-none col-start-1 row-start-1 font-mono text-sm leading-6">
        {lines.map((line, i) => {
          const node = highlightLine(line, fenced[i] ?? false, `l${i}`);
          const dim = focusMode && (i < focusA || i > focusB);
          return (
            <div key={i} className={cn("min-h-6 transition-opacity duration-200", dim && "opacity-25")}>
              {node}
              {line === "" ? "\u200B" : null}
            </div>
          );
        })}
        {!value && placeholder && <div className="absolute inset-0 text-muted-foreground">{placeholder}</div>}
      </div>
      <textarea
        ref={ta}
        {...rest}
        value={value}
        spellCheck
        onChange={(e) => {
          onChange(e.target.value);
          setCursor(e.target.selectionStart);
        }}
        onSelect={(e) => setCursor(e.currentTarget.selectionStart)}
        onKeyDown={onKeyDown}
        onClick={onClickBox}
        className="col-start-1 row-start-1 h-full w-full resize-none overflow-hidden bg-transparent font-mono text-sm leading-6 text-transparent caret-primary focus:outline-none"
      />
    </div>
  );
});
