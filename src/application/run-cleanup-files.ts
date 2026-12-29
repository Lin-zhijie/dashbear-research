import { promises as fs, lstatSync, realpathSync, readFileSync } from "node:fs";
import path from "node:path";
import { inspectMarkdown } from "./report-markdown.js";
import type { TopicRecord } from "../domain/types.js";
import type { RunRecord } from "../domain/run.js";

export function ownedPath(topic: TopicRecord, relative: string) {
  if (!/^runs\/(?:(?:change|daily|explore)|archive\/(?:adopted|lessons|daily))\/[^/\\:]+$/.test(relative)
    || /[ .]$/.test(relative)) throw Error("任务目录不符合约定");
  return path.join(topic.workspaceRoot, relative);
}

export function realDirectory(root: string, directory: string) {
  if (!lstatSync(root).isDirectory() || realpathSync(root) !== root) throw Error("课题根目录已重定向");
  const relative = path.relative(root, directory);
  if (!relative || relative.startsWith("..") || path.isAbsolute(relative)) throw Error("目录越界");
  let current = root;
  for (const part of relative.split(path.sep)) {
    current = path.join(current, part);
    if (!lstatSync(current).isDirectory()) throw Error("跳过链接或非目录");
  }
  if (realpathSync(current) !== path.join(realpathSync(root), relative)) throw Error("目录已重定向");
}

export function verifyOwner(topic: TopicRecord, run: Pick<RunRecord,"relativeDirectory"|"id"|"directoryPath">, directory = run.directoryPath) {
  if (ownedPath(topic, run.relativeDirectory) !== run.directoryPath) throw Error("任务路径不匹配");
  realDirectory(topic.workspaceRoot, directory);
  const mirror = path.join(directory,"run.json");
  if (!lstatSync(mirror).isFile()) throw Error("无有效身份文件");
  const value = JSON.parse(readFileSync(mirror,"utf8"));
  if (value.id !== run.id || value.topicId !== topic.id) throw Error("任务身份不匹配");
  return value.schemaVersion;
}

export function stamp(stat: import("node:fs").Stats) {
  return [stat.dev,stat.ino,stat.size,stat.mtimeMs,stat.ctimeMs].join(":");
}

export async function inventory(root: string, stop: () => boolean) {
  const entries = new Map<string,string>();
  const files: string[] = [];
  let bytes = 0, lastWrite = 0;
  async function visit(file: string) {
    if (stop()) throw Error("维护已停止");
    const stat = await fs.lstat(file);
    if (!stat.isFile() && !stat.isDirectory()) throw Error("跳过链接或特殊文件");
    lastWrite = Math.max(lastWrite, stat.mtimeMs);
    entries.set(file,stamp(stat));
    if (stat.isFile()) {
      bytes += stat.size;
      files.push(path.relative(root,file).split(path.sep).join("/"));
    } else {
      for (const name of await fs.readdir(file)) {
        if (/^(?:candidate-worktree|\.git)$/i.test(name)) throw Error("保留工作区");
        await visit(path.join(file,name));
      }
    }
  }
  await visit(root);
  return { entries, files, bytes, lastWrite };
}

export function unchanged(entries: Map<string,string>) {
  for (const [file, key] of entries) {
    const stat = lstatSync(file, {throwIfNoEntry:false});
    if (!stat || stamp(stat) !== key) return false;
  }
  return true;
}

function key(file: string) {
  return process.platform === "win32" ? file.toLowerCase() : file;
}

// Index local Markdown targets and structured file references once per topic.
// Generated parent indexes are projections and do not own the referenced files.
export async function incomingReferences(topic: TopicRecord, stop: () => boolean) {
  const refs = new Map<string,Set<string>>();
  const root = topic.workspaceRoot;
  const documents = new Map<string,string>();
  const linkedRuns = new Set<string>();
  async function visit(directory: string) {
    if (stop()) throw Error("维护已停止");
    for (const item of await fs.readdir(directory,{withFileTypes:true})) {
      const file = path.join(directory,item.name);
      const relative = path.relative(root,file).split(path.sep).join("/");
      if (item.isDirectory()) {
        if (/^(?:\.git|node_modules|\.recovery|candidate-worktree|\.venv)$/i.test(item.name)
          || /^runs\/(?:change|daily|explore|archive\/[^/]+)\/[^/]+\/tmp$/i.test(relative)) continue;
        await visit(file);
      } else if (item.isFile() && /\.(?:md|markdown|json|mdx)$/i.test(item.name)) {
        if (/^runs\/(?:change|daily|explore|archive\/[^/]+)\/[^/]+\/(?:manifest\.json|manifest-history\/|run\.json)/.test(relative)) continue;
        const stat = await fs.lstat(file);
        if (!stat.isFile()) throw Error("引用来源已变更");
        documents.set(file,stamp(stat));
        const text = (await fs.readFile(file,"utf8")).replace(/<!-- dashbear-run-index:start -->[\s\S]*?<!-- dashbear-run-index:end -->/g,"");
        const target = (raw: string) => {
          let name = raw.trim().split(/[?#]/)[0]!;
          if (!name || /^(?:https?:|data:)/i.test(name)) return;
          try { name = decodeURIComponent(name); } catch { /* keep literal names */ }
          name = name.replaceAll("\\","/");
          const resolved = path.resolve(name.startsWith("runs/") ? root : directory, name);
          if (!key(resolved).startsWith(key(path.join(root,"runs")+path.sep))) return;
          for (let parent = resolved; parent !== path.dirname(parent); parent = path.dirname(parent)) {
            const sources = refs.get(key(parent)) ?? new Set<string>();
            sources.add(file);
            refs.set(key(parent),sources);
          }
        };
        if (item.name.endsWith(".json")) {
          try {
            JSON.parse(text,(field,val) => {
              if (field === "linkedRuns" && Array.isArray(val)) {
                for (const link of val) if (typeof link?.runId === "string") linkedRuns.add(link.runId);
              }
              if (typeof val === "string" && /[\\/]/.test(val)) target(val);
              return val;
            });
          } catch {
            if (item.name === "progress.json") throw Error("无法核对进展引用");
          }
        }
        if (!item.name.endsWith(".json")) {
          for (const ref of inspectMarkdown(text).references) target(ref.target);
        }
        for (const match of text.matchAll(/(?:\]\(\s*|^\s*\[[^\]]+\]:\s*|(?:href|src)=["'])(?:<([^>]+)>|([^)"'\r\n]+))/gim))
          target((match[1] ?? match[2]!).replace(/\s+["'].*$/,""));
      }
    }
  }
  await visit(root);
  return { documents, linkedRuns, forget(directory: string) {
    for (const file of documents.keys()) if (key(file).startsWith(key(directory+path.sep))) documents.delete(file);
  }, has(directory: string) {
    return [...(refs.get(key(directory)) ?? [])].some(source => !key(source).startsWith(key(directory + path.sep)));
  }};
}
