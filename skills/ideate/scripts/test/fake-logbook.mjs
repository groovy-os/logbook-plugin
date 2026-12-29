// A Logbook with one board of projects, in memory: what write_project_plan,
// read_project_plan and update_project's save_spec promise about versions, which
// logs a project holds and what is written in its conversation, no more. Its answers have the fields the real ones
// have (logbook-answers.json; project-news.test.mjs compares them), and what it says
// in a sentence is worded as theirs (logbook-replies.json). Used by the
// project session's tests. People and garden are invented.

import { createServer } from "node:http";

export const KEYS = { ana: `lgbk_${"a".repeat(43)}`, bo: `lgbk_${"b".repeat(43)}` };
const PEOPLE = { [KEYS.ana]: { name: "Ana", email: "ana@acme.test" }, [KEYS.bo]: { name: "Bo", email: "bo@acme.test" } };

/**
 * `t` closes it. Options: `off` (projects are not switched on), `noTools` (a
 * Logbook from before projects; or a RegExp, for the tools it doesn't have), `labels`
 * (the board's; none is answered in a sentence). On the answer: `calls` (every tool called),
 * `lose(name, times)` (do it, and drop the answer), `cut(name, on)` (drop
 * its requests unread, until it is mended with false), `before(name, fn)` and `after(name, fn)` (something else
 * happens first, or right after it, once),
 * `answer(name, status, type, body)` (it can't, once: this comes back instead),
 * `always(name, status, type, body)` (the same each time, until it is `always(name)`),
 * `stop(kill, n, unheard)` (the Mac stops once `n` writes have landed: before the
 * next one is sent or, `unheard`, before it hears of the last),
 * `messages` (put in front of the next answer), `page` (how many answers one read
 * gives), `rows` (how many logs one page of the list gives), `talk` (how many posts one page
 * of the conversation gives), `person` (what people
 * do in the app), `state()` (all it holds, to give
 * another one as `from`).
 */
export async function fakeLogbook(t, { off = false, noTools = false, done = "", launch = null, from = null, labels = ["backend", "front-end"] } = {}) {
  const had = structuredClone(from ?? {});
  let clock = had.clock ?? Date.parse("2026-12-28T10:00:00.000Z");
  const now = () => new Date((clock += 1000)).toISOString();
  const project = had.project ?? { ref: "PRJ-4", title: "Rent a plot online", goal: "People rent a garden plot without phoning.", done_statement: done, launch_on: launch, status: "open", people: [], repos: [], created_by: "Ana", created_at: now(), updated_at: now(), finds: [] };
  const specs = new Map(had.specs); // name -> versions
  const versions = had.versions ?? []; // { version, state, plan, written_by, written_at, copy_of, sent_back, accepted }
  const said = had.said ?? [];
  const posts = had.posts ?? []; // the project's conversation, oldest first
  const logs = had.logs ?? []; // every epic and log: { ref, kind, title, summary, created_by, status, archived, in_project, deleted, key, note, added }
  const lost = new Map();
  const cuts = new Set();
  const firsts = new Map();
  const nexts = new Map();
  const answers = new Map();
  const steady = new Map();
  const self = { calls: [], messages: null, page: Infinity, rows: 200, talk: 50, tools: null, project, specs, versions, said, posts, logs, busy: 0, get filed() { return filed(); } };
  self.lose = (name, times = 1) => lost.set(name, times);
  self.cut = (name, on = true) => (on ? cuts.add(name) : cuts.delete(name));
  self.before = (name, fn) => firsts.set(name, fn);
  self.after = (name, fn) => nexts.set(name, fn);
  self.answer = (name, ...reply) => answers.set(name, reply);
  self.always = (name, ...reply) => (reply.length ? steady.set(name, reply) : steady.delete(name));
  let stop = null;
  const halt = (req) => (stop.kill(), (stop = null), req.socket.destroy());
  self.stop = (kill, left, unheard = false) => (stop = { kill, left, unheard });
  self.state = () => structuredClone({ clock, project, specs: [...specs], versions, said, posts, logs });

  const latest = () => versions.at(-1);
  const filed = () => logs.filter((l) => l.key).map((l) => ({ key: l.key, kind: l.kind, ref: l.ref, title: l.title, deleted: l.deleted, in_project: l.in_project && !l.deleted, note: l.note ?? null }));
  const held = () => logs.filter((l) => l.in_project && !l.deleted);
  const byRef = (ref) => logs.find((l) => l.ref === ref);
  const row = (l) => ({
    ref: l.ref, title: l.title, ...(l.kind === "epic" && { kind: "epic", children: "0/1" }), work_project: "PRJ-4", ...(l.summary && { summary: l.summary }), ...(l.kind === "log" && { size: "M" }),
    status: l.status, priority: "medium", created_by: l.created_by, ...(l.archived && { archived: true }), updated: project.updated_at,
  });
  const next = () => `LOG-${logs.length + 1}`;
  const HINT = "Logbook's own hint for the agent.";
  const head = (v) => ({ version: v.version, state: v.state, epics: v.plan.epics.length, logs: v.plan.logs.length, size: 1, written_by: v.written_by, written_at: v.written_at, copy_of: v.copy_of, accepted: v.accepted ?? null, sent_back: v.sent_back ? { version: v.version, ...v.sent_back } : null });
  const open = (state, plan, me, copy_of = null) => {
    if (latest()?.state === "ready") latest().state = "superseded";
    versions.push({ version: versions.length + 1, state, plan, by: me, written_by: `claude (${me})`, written_at: now(), copy_of });
    return latest();
  };
  const own = () => (({ finds: _, ...rest }) => rest)(project);
  const view = (s) => ({ name: s.name, version: s.version, size: s.text.length, for_agents: s.for_agents, summary: s.summary, saved_by: s.saved_by, saved_at: s.saved_at });
  const tools = {
    whoami: (_, me) => ({ ...me, orgRole: "member", project: { slug: "plots", name: "Plots" } }),
    list_projects: () => ({ total: 1, work_projects: [{ ref: project.ref, title: project.title, status: project.status, launch_on: project.launch_on, people: project.people.map((p) => p.name), updated_at: project.updated_at }] }),
    list_backlog(a) {
      if (a.project !== "PRJ-4") return { error: "not_found", message: `There is no ${a.project} on this board.` };
      const all = held().filter((l) => (a.include_done || l.status !== "done") && (a.include_archived || !l.archived)).reverse();
      const items = all.slice(a.offset ?? 0, (a.offset ?? 0) + Math.min(a.limit ?? 50, self.rows)).map(row);
      const more = all.length - (a.offset ?? 0) - items.length;
      return { total: all.length, returned: items.length, offset: a.offset ?? 0, items, ...(more > 0 && { note: HINT }) };
    },
    list_labels: () => (labels.length ? labels.map((label) => ({ label, count: 0 })) : "No labels defined yet — use create_label."),
    get_project(a) {
      if (a.project !== "PRJ-4") return { error: "not_found", message: `There is no ${a.project} on this board.` };
      if (a.spec) return { ref: "PRJ-4", spec: { ...view(specs.get(a.spec).at(-1)), latest_version: specs.get(a.spec).length, text: specs.get(a.spec).at(-1).text } };
      const added = held().filter((l) => l.added).map((l) => ({ ref: l.ref, kind: l.kind, title: l.title, ...l.added }));
      return { ...project, specs: [...specs.values()].map((v) => view(v.at(-1))), plan: latest() ? head(latest()) : null, added_after_start: added };
    },
    update_project(a, me) {
      for (const k of ["goal", "done_statement", "launch_on", "status"]) if (k in a) project[k] = a[k];
      const s = a.save_spec;
      if (!s) return { changed: true, ...own() };
      const had = specs.get(s.name) ?? [];
      if (s.expected_version !== undefined && s.expected_version !== had.length) return { error: "version_conflict", message: "at another version", current_version: had.length };
      const last = had.at(-1);
      const next = { name: s.name, version: had.length + 1, text: s.text, for_agents: s.for_agents ?? last?.for_agents ?? false, summary: s.summary ?? last?.summary ?? "", saved_by: `claude (${me.name})`, saved_at: now() };
      if (last && last.text === next.text && last.summary === next.summary) return { changed: false, ...own(), spec: { new_version: false, ...view(last) } };
      specs.set(s.name, [...had, next]);
      return { changed: true, ...own(), spec: { new_version: true, ...view(next) } };
    },
    read_project_plan(a) {
      const v = a.version ? versions[a.version - 1] : latest();
      if (!v) return { ref: "PRJ-4", version: null, message: HINT };
      const back = versions.findLast((x) => x.sent_back);
      const responses = said.filter((r) => r.number > (a.since ?? 0)).slice(0, self.page);
      const cursor = responses.at(-1)?.number ?? a.since ?? 0;
      const page = { ref: "PRJ-4", ...head(v), latest_version: latest().version, sent_back: back ? { version: back.version, ...back.sent_back } : null, note: HINT, responses, cursor, more: cursor < said.length };
      return a.since === undefined ? { ...page, filed: filed(), plan: v.plan } : page;
    },
    /** Newest first; with `after`, what came after it, oldest first. */
    read_project_channel(a) {
      const place = (i) => Buffer.from(`${posts[i].at}|${posts[i].id}`).toString("base64url");
      const at = a.after === undefined ? -1 : posts.findIndex((_, i) => place(i) === a.after);
      if (a.after !== undefined && at < 0) return { error: "validation_failed", message: "`after` is not a cursor this tool gave. Read without it to start from the newest. Nothing was read." };
      const page = a.after !== undefined ? posts.slice(at + 1, at + 1 + self.talk) : posts.slice(-self.talk).reverse();
      const last = a.after !== undefined ? at + page.length : posts.length - 1;
      return { ref: "PRJ-4", note: HINT, posts: page, ...(last >= 0 && { cursor: place(last) }), ...(a.after !== undefined ? { more: last < posts.length - 1 } : page.length < posts.length && { older: place(posts.length - page.length) }) };
    },
    write_project_plan(a, me) {
      const v = latest();
      if (v?.state === "accepted") return { error: "conflict", message: "This plan was accepted." };
      const strange = [...new Set([...a.plan.epics, ...a.plan.logs].flatMap((x) => x.labels ?? []))].filter((l) => !labels.includes(l));
      if (strange.length) return { error: "validation_failed", message: `This plan can't be saved: this board has no label ${strange.map((l) => `"${l}"`).join(", or ")}. list_labels lists its labels, and create_label makes one. Nothing was written.` };
      if (!a.draft && !a.plan.logs.length) return { error: "validation_failed", message: "logs is empty" };
      const state = a.draft ? "draft" : "ready";
      const same = v && JSON.stringify(v.plan) === JSON.stringify(a.plan);
      if (same && v.state === state) return { ref: "PRJ-4", saved: false, new_version: false, ...head(v), next: HINT };
      if (v?.state === "draft" && (v.by === me.name || v.copy_of !== null)) {
        Object.assign(v, { plan: a.plan, state, by: me.name, written_by: `claude (${me.name})`, written_at: now(), copy_of: null });
        return { ref: "PRJ-4", saved: true, new_version: false, ...head(v), next: HINT };
      }
      return { ref: "PRJ-4", saved: true, new_version: true, ...head(open(state, a.plan, me.name)), next: HINT };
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
        if (logs.some((l) => l.key === x.key)) continue;
        const gone = [x.epic, ...(x.blocked_by ?? [])].map((key) => logs.find((l) => l.key === key)).find((l) => l?.deleted);
        logs.push({ ref: next(), key: x.key, kind, title: x.title, summary: x.summary, created_by: by, status: "backlog", archived: false, in_project: true, deleted: false, note: gone ? `Filed without "${gone.key}" (${gone.ref}), which was deleted.` : null });
      }
    },
    sendBack(by, note) {
      const v = latest();
      Object.assign(v, { state: "sent_back", sent_back: { by, at: now(), note } });
      open("draft", v.plan, by, v.version);
    },
    /** Someone's agent files a log into the project; once its plan is accepted Logbook keeps why. */
    put(by, title, why, kind = "log") {
      const added = latest()?.state === "accepted" ? { reason: why, by: `claude (${by})`, at: now() } : null;
      logs.push({ ref: next(), kind, title, summary: added ? "In short" : why, created_by: by, status: "backlog", archived: false, in_project: true, deleted: false, added });
      return logs.at(-1).ref;
    },
    /** What people do to one log: { title }, { deleted }, { in_project }, { status }, { archived }. */
    change: (ref, fields) => Object.assign(byRef(ref), fields),
    /** The project's own page: its goal, its date, whether it is open. */
    edit: (fields) => Object.assign(project, fields),
    /** Something written in the project's conversation; { by: "agent" }, by someone's agent. */
    post: (from, text, over = {}) => posts.push({ id: `post-${posts.length + 1}`, at: now(), by: "person", from: over.by === "agent" ? `claude (${from})` : from, kind: "note", ...(over.by !== "logbook" && { audience: "everyone" }), ...over, text }),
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
      const writes = ["update_project", "write_project_plan"].includes(name);
      if (writes && stop?.left === 0 && !stop.unheard) return halt(req);
      if (firsts.has(name)) (firsts.get(name)(), firsts.delete(name));
      self.calls.push({ name, args, by: me.name });
      if (answers.has(name) || steady.has(name)) {
        const [status, type, text] = answers.get(name) ?? steady.get(name);
        answers.delete(name);
        return res.writeHead(status, { "Content-Type": type }).end(text);
      }
      let v;
      if (!Object.hasOwn(tools, name) || (noTools && (noTools === true ? /project/ : noTools).test(name))) v = args.board === undefined ? `MCP error -32602: Tool ${name} not found` : `Error: ${name} doesn't take \`board\`: it acts on this connection's board. list_boards → accepts_board lists the tools that do.`;
      else if ((args.board ?? "plots") !== "plots") v = `Error: No board "${args.board}" that this key can reach. Call list_boards for the slugs you can use.`;
      else if (off && /project/.test(name)) v = { error: "not_enabled", message: "Projects are not switched on." };
      else if (self.busy > 0 && /^write/.test(name)) (self.busy -= 1), (v = { error: "busy", message: "busy", retry_after_seconds: 0.01 });
      else v = structuredClone(tools[name](args, me));
      if (writes && stop && (stop.left -= 1) === 0 && stop.unheard) return halt(req);
      if (nexts.has(name)) (nexts.get(name)(), nexts.delete(name));
      if ((lost.get(name) ?? 0) > 0) {
        lost.set(name, lost.get(name) - 1);
        return req.socket.destroy();
      }
      let text = typeof v === "string" ? v : JSON.stringify(v, null, 2);
      if (self.messages) (text = `${self.messages}\n\n${text}`), (self.messages = null);
      const result = { content: [{ type: "text", text }, { type: "text", text: 'Board: plots — "Plots".' }], ...(/^MCP error/.test(v) && { isError: true }) };
      res.writeHead(200, { "Content-Type": "text/event-stream" });
      res.end(`event: message\ndata: ${JSON.stringify({ jsonrpc: "2.0", id: 1, result })}\n\n`);
    });
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  t.after(() => (server.closeAllConnections(), server.close()));
  self.url = `http://127.0.0.1:${server.address().port}/api/mcp`;
  return self;
}
