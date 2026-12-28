// A Logbook with one board of projects, in memory: what write_project_plan,
// read_project_plan and update_project's save_spec promise about versions, and
// no more. Used by the project session's tests. People and garden are invented.

import { createServer } from "node:http";

export const KEYS = { ana: `lgbk_${"a".repeat(43)}`, bo: `lgbk_${"b".repeat(43)}` };
const PEOPLE = { [KEYS.ana]: { name: "Ana", email: "ana@acme.test" }, [KEYS.bo]: { name: "Bo", email: "bo@acme.test" } };

/**
 * `t` closes it. Options: `off` (projects are not switched on), `noTools` (a
 * Logbook from before projects). On the answer: `calls` (every tool called),
 * `lose(name, times)` (do it, and drop the answer), `cut(name, on)` (drop
 * its requests unread, until it is mended with false), `before(name, fn)` and `after(name, fn)` (something else
 * happens first, or right after it, once),
 * `answer(name, status, type, body)` (it can't, once: this comes back instead),
 * `messages` (put in front of the next answer), `page` (how many answers one read
 * gives), `person` (what people do in the app), `state()` (all it holds, to give
 * another one as `from`).
 */
export async function fakeLogbook(t, { off = false, noTools = false, done = "", launch = null, from = null } = {}) {
  const had = structuredClone(from ?? {});
  let clock = had.clock ?? Date.parse("2026-12-28T10:00:00.000Z");
  const now = () => new Date((clock += 1000)).toISOString();
  const project = had.project ?? { ref: "PRJ-4", title: "Rent a plot online", goal: "People rent a garden plot without phoning.", done_statement: done, launch_on: launch, status: "open", people: [], repos: [], finds: [] };
  const specs = new Map(had.specs); // name -> versions
  const versions = had.versions ?? []; // { version, state, plan, written_by, written_at, copy_of, sent_back, accepted }
  const said = had.said ?? [];
  const filed = had.filed ?? [];
  const lost = new Map();
  const cuts = new Set();
  const firsts = new Map();
  const nexts = new Map();
  const answers = new Map();
  const self = { calls: [], messages: null, page: Infinity, tools: null, project, specs, versions, said, filed, busy: 0 };
  self.lose = (name, times = 1) => lost.set(name, times);
  self.cut = (name, on = true) => (on ? cuts.add(name) : cuts.delete(name));
  self.before = (name, fn) => firsts.set(name, fn);
  self.after = (name, fn) => nexts.set(name, fn);
  self.answer = (name, ...reply) => answers.set(name, reply);
  self.state = () => structuredClone({ clock, project, specs: [...specs], versions, said, filed });

  const latest = () => versions.at(-1);
  const head = (v) => ({ version: v.version, state: v.state, epics: v.plan.epics.length, logs: v.plan.logs.length, size: 1, written_by: v.written_by, written_at: v.written_at, copy_of: v.copy_of, accepted: v.accepted ?? null, sent_back: v.sent_back ?? null });
  const open = (state, plan, me, copy_of = null) => {
    if (latest()?.state === "ready") latest().state = "superseded";
    versions.push({ version: versions.length + 1, state, plan, by: me, written_by: `claude (${me})`, written_at: now(), copy_of });
    return latest();
  };
  const view = (s) => ({ name: s.name, version: s.version, size: s.text.length, for_agents: s.for_agents, summary: s.summary, saved_by: s.saved_by, saved_at: s.saved_at });
  const tools = {
    whoami: (_, me) => ({ ...me, project: { slug: "plots" } }),
    list_projects: () => ({ total: 1, work_projects: [project] }),
    list_labels: () => [{ label: "backend", count: 0 }, { label: "front-end", count: 0 }],
    get_project(a) {
      if (a.project !== "PRJ-4") return { error: "not_found", message: `There is no ${a.project} on this board.` };
      if (a.spec) return { ref: "PRJ-4", spec: { ...view(specs.get(a.spec).at(-1)), text: specs.get(a.spec).at(-1).text } };
      return { ...project, specs: [...specs.values()].map((v) => view(v.at(-1))), plan: null };
    },
    update_project(a, me) {
      for (const k of ["goal", "done_statement", "launch_on", "status"]) if (k in a) project[k] = a[k];
      const s = a.save_spec;
      if (!s) return { changed: true, ...project };
      const had = specs.get(s.name) ?? [];
      if (s.expected_version !== undefined && s.expected_version !== had.length) return { error: "version_conflict", message: "at another version", current_version: had.length };
      const last = had.at(-1);
      const next = { name: s.name, version: had.length + 1, text: s.text, for_agents: s.for_agents ?? last?.for_agents ?? false, summary: s.summary ?? last?.summary ?? "", saved_by: `claude (${me.name})`, saved_at: now() };
      if (last && last.text === next.text && last.summary === next.summary) return { changed: false, ...project, spec: { new_version: false, ...view(last) } };
      specs.set(s.name, [...had, next]);
      return { changed: true, ...project, spec: { new_version: true, ...view(next) } };
    },
    read_project_plan(a) {
      const v = a.version ? versions[a.version - 1] : latest();
      if (!v) return { ref: "PRJ-4", version: null, message: "no plan yet" };
      const back = versions.findLast((x) => x.sent_back);
      const responses = said.filter((r) => r.number > (a.since ?? 0)).slice(0, self.page);
      const cursor = responses.at(-1)?.number ?? a.since ?? 0;
      const page = { ref: "PRJ-4", ...head(v), latest_version: latest().version, sent_back: back ? { version: back.version, ...back.sent_back } : null, responses, cursor, more: cursor < said.length };
      return a.since === undefined ? { ...page, filed, plan: v.plan } : page;
    },
    write_project_plan(a, me) {
      const v = latest();
      if (v?.state === "accepted") return { error: "conflict", message: "This plan was accepted." };
      if (!a.draft && !a.plan.logs.length) return { error: "validation_failed", message: "logs is empty" };
      const state = a.draft ? "draft" : "ready";
      const same = v && JSON.stringify(v.plan) === JSON.stringify(a.plan);
      if (same && v.state === state) return { ref: "PRJ-4", saved: false, new_version: false, ...head(v) };
      if (v?.state === "draft" && (v.by === me.name || v.copy_of !== null)) {
        Object.assign(v, { plan: a.plan, state, by: me.name, written_by: `claude (${me.name})`, written_at: now(), copy_of: null });
        return { ref: "PRJ-4", saved: true, new_version: false, ...head(v) };
      }
      return { ref: "PRJ-4", saved: true, new_version: true, ...head(open(state, a.plan, me.name)) };
    },
  };
  self.tools = tools;
  self.person = {
    /** `first`: only so many are filed for now. */
    accept(by, first = Infinity) {
      const v = latest();
      if (v.state !== "ready" && v.accepted?.complete !== false) throw new Error(`version ${v.version} is ${v.state}: nobody can accept it`);
      Object.assign(v, { state: "accepted", accepted: { by, at: v.accepted?.at ?? now(), complete: first === Infinity } });
      for (const [kind, x] of [...v.plan.epics.map((e) => ["epic", e]), ...v.plan.logs.map((l) => ["log", l])].slice(0, first)) {
        if (!filed.some((f) => f.key === x.key)) filed.push({ key: x.key, kind, ref: `LOG-${filed.length + 1}`, title: x.title, deleted: false, in_project: true, note: null });
      }
    },
    sendBack(by, note) {
      const v = latest();
      Object.assign(v, { state: "sent_back", sent_back: { by, at: now(), note } });
      open("draft", v.plan, by, v.version);
    },
    /** The project's own page: its goal, its date, whether it is open. */
    edit: (fields) => Object.assign(project, fields),
    say: (by, text, question = null, asked = null) => said.push({ number: said.length + 1, kind: question ? "answer" : "comment", version: latest().version, question, asked, by, at: now(), text }),
  };

  const server = createServer((req, res) => {
    let body = "";
    req.on("data", (d) => (body += d));
    req.on("end", () => {
      const { name, arguments: args } = JSON.parse(body).params;
      const me = PEOPLE[(req.headers.authorization ?? "").replace("Bearer ", "")];
      if (!me) return res.writeHead(401).end("{}");
      if (cuts.has(name)) return req.socket.destroy();
      if (firsts.has(name)) (firsts.get(name)(), firsts.delete(name));
      self.calls.push({ name, args, by: me.name });
      if (answers.has(name)) {
        const [status, type, text] = answers.get(name);
        answers.delete(name);
        return res.writeHead(status, { "Content-Type": type }).end(text);
      }
      let v;
      if (!Object.hasOwn(tools, name) || (noTools && /project/.test(name))) v = `MCP error -32602: Tool ${name} not found`;
      else if (off && /project/.test(name)) v = { error: "not_enabled", message: "Projects are not switched on." };
      else if (self.busy > 0 && /^write/.test(name)) (self.busy -= 1), (v = { error: "busy", message: "busy", retry_after_seconds: 0.01 });
      else v = structuredClone(tools[name](args, me));
      if (nexts.has(name)) (nexts.get(name)(), nexts.delete(name));
      if ((lost.get(name) ?? 0) > 0) {
        lost.set(name, lost.get(name) - 1);
        return req.socket.destroy();
      }
      let text = typeof v === "string" ? v : JSON.stringify(v, null, 2);
      if (self.messages) (text = `${self.messages}\n\n${text}`), (self.messages = null);
      const result = { content: [{ type: "text", text }, { type: "text", text: 'Board: plots — "Plots".' }], ...(typeof v === "string" && { isError: true }) };
      res.writeHead(200, { "Content-Type": "text/event-stream" });
      res.end(`event: message\ndata: ${JSON.stringify({ jsonrpc: "2.0", id: 1, result })}\n\n`);
    });
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  t.after(() => (server.closeAllConnections(), server.close()));
  self.url = `http://127.0.0.1:${server.address().port}/api/mcp`;
  return self;
}
