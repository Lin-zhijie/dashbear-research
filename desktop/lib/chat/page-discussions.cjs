// 讨论只保存关联。会话消息、原生身份、草稿和执行回执仍由 Journal 独立维护。
const { randomUUID } = require("node:crypto");
const { context, checked, fingerprint, prompt } = require("./page-context.cjs");
const { open, receiver } = require("./residents.cjs");
const outputs = require("./output-history.cjs");
const NONE = new Set();
const mutations = new Set(["new", "send", "queue", "invite", "switch", "remove", "consult", "dispatch",
  "cancelQueue", "sendNext", "dismiss"]);

class Discussions {
  constructor(host) {
    this.host = host;
    const { j } = host;
    const db = this.db = j.db;
    this.locks = new Map();
    this.writes = new Set();
    outputs.init(db);

    db.exec(`
      CREATE TABLE IF NOT EXISTS page_rooms (
        id TEXT PRIMARY KEY, topic TEXT NOT NULL, page TEXT NOT NULL, object TEXT NOT NULL,
        title TEXT NOT NULL, updated INTEGER NOT NULL, data TEXT NOT NULL);
      CREATE INDEX IF NOT EXISTS rooms_by_object ON page_rooms(topic,page,object,updated DESC);
      CREATE TABLE IF NOT EXISTS page_turns (
        topic TEXT NOT NULL, op TEXT NOT NULL, hash TEXT NOT NULL, room TEXT NOT NULL,
        session TEXT NOT NULL, kind TEXT NOT NULL, delivery TEXT NOT NULL, turn TEXT,
        body TEXT NOT NULL, proposal TEXT, PRIMARY KEY(topic,op));
      CREATE UNIQUE INDEX IF NOT EXISTS page_delivery ON page_turns(session,delivery);
      CREATE UNIQUE INDEX IF NOT EXISTS page_turn ON page_turns(session,turn) WHERE turn IS NOT NULL;
      CREATE UNIQUE INDEX IF NOT EXISTS page_proposal ON page_turns(proposal) WHERE proposal IS NOT NULL;
      CREATE INDEX IF NOT EXISTS page_origin ON page_turns(room,session);
      CREATE TABLE IF NOT EXISTS page_items(room TEXT NOT NULL,message TEXT PRIMARY KEY);
      CREATE INDEX IF NOT EXISTS page_history ON page_items(room);
      CREATE INDEX IF NOT EXISTS page_executors ON sessions(topic,json_extract(data,'$.updatedAt') DESC)
        WHERE json_extract(data,'$.role')='subchat' AND json_extract(data,'$.residentPage') IS NULL
        AND json_extract(data,'$.archived')=0;
    `);
    // 旧讨论只索引了正文。一次性补齐活动关联，不复制原文或改变原始消息。
    if (!db.prepare("SELECT 1 FROM sqlite_master WHERE name='page_activity'").get()) {
      j.transaction(()=>db.exec(`
        CREATE TABLE page_activity(room TEXT NOT NULL,message TEXT PRIMARY KEY);
        INSERT INTO page_activity SELECT t.room,m.id FROM messages m
          JOIN page_turns t ON t.session=m.session AND t.turn=json_extract(m.data,'$.turnId')
          WHERE json_extract(m.data,'$.type') IN ('tool','thinking') ORDER BY m.rowid;
        CREATE INDEX activity_history ON page_activity(room);
        CREATE INDEX page_pending ON messages(session) WHERE json_extract(data,'$.request.state')='pending';
      `));
    }
    j.pageAppend = (s, m) => {
      const activity = m.type==="tool" || m.type==="thinking";
      if (!m.turnId || !activity && !["user","assistant","error","request","notice"].includes(m.type)) return;
      const ref = this.turn(s.sessionId, m.turnId);
      if (!ref) return;
      db.prepare(activity ? "INSERT OR IGNORE INTO page_activity VALUES(?,?)" : "INSERT OR IGNORE INTO page_items VALUES(?,?)").run(ref.room, m.id);
      db.prepare("UPDATE page_rooms SET updated=? WHERE id=?").run(Date.now(), ref.room);
    };
  }
  recordOutputs(s, changes) {
    const job = outputs.record(this.db, {
      topicId: s.topicId, sessionId: s.sessionId, turnId: s.turnId, root: s.cwd, changes,
    }).catch(() => console.warn("未能登记文件版本，保留原执行结果")).finally(() => this.writes.delete(job));
    this.writes.add(job);
  }
  close() {
    return Promise.allSettled([...this.locks.values(), ...this.writes]);
  }
  turn(session, turn) {
    if (!turn) return;
    return this.db.prepare("SELECT room,kind FROM page_turns WHERE session=? AND turn=?").get(session,turn);
  }
  isConsultation(s) {
    return this.turn(s.sessionId,s.turnId)?.kind === "consult";
  }
  recordTurn(s, op) {
    return this.db.prepare("UPDATE page_turns SET turn=? WHERE session=? AND delivery=? AND turn IS NULL RETURNING body")
      .get(s.turnId, s.sessionId, op)?.body;
  }
  // 队列有自己的待发项 ID。入队和换绑在同一个 SQLite 事务完成。
  queued(s, request, item) {
    this.db.prepare("UPDATE page_turns SET delivery=? WHERE session=? AND delivery=? AND kind IN ('queue','consult')")
      .run(item, s.sessionId, request);
  }
  // 原会话撤回、改写或改作插话时，保留去重凭证，后来的私聊不再投影进原讨论。
  detached(s, item) {
    this.db.prepare(`UPDATE page_turns SET kind='detached',delivery='detached-'||op
      WHERE session=? AND delivery=? AND turn IS NULL`).run(s.sessionId,item);
  }
  room(topicId, id) {
    const r = this.db.prepare("SELECT data FROM page_rooms WHERE topic=? AND id=?").get(topicId,id);
    if (!r) throw Error("原讨论不属于当前课题或已不可用");
    return JSON.parse(r.data);
  }
  save(r) {
    this.db.prepare(`INSERT INTO page_rooms VALUES(?,?,?,?,?,?,?)
      ON CONFLICT(id) DO UPDATE SET data=excluded.data,updated=excluded.updated,title=excluded.title`)
      .run(r.id,r.topic,r.page,r.key,r.title,Date.now(),JSON.stringify(r));
  }
  recent(topic, page, key) {
    return this.db.prepare(`SELECT id AS discussionId,title,updated AS updatedAt FROM page_rooms
      WHERE topic=? AND page=? AND object=? ORDER BY updated DESC LIMIT 12`).all(topic,page,key);
  }
  // 只把有记录的版本称为文件变更。派工和参与过讨论都不等于创作。
  candidates(topic, page, c, excluded = NONE) {
    const ids = new Map();
    if (c?.path) {
      for (const item of outputs.recent(this.db,topic,c.path,c.revision)) {
        if (!ids.has(item.sessionId)) ids.set(item.sessionId, c.revision ? "修改过此版本" : "该路径的历史变更");
      }
    }
    if (c) {
      const evidence = this.db.prepare(`SELECT t.session,t.kind FROM page_turns t
        JOIN page_rooms r ON t.room=r.id WHERE r.topic=? AND r.page=? AND r.object=?
        AND t.turn IS NOT NULL AND t.kind!='consult' ORDER BY r.updated DESC LIMIT 32`).all(topic,page,c.key);
      for (const e of evidence) if (!ids.has(e.session)) ids.set(e.session, e.kind === "dispatch" ? "受派处理过此对象" : "讨论过此对象");
    }
    const rows = this.db.prepare(`SELECT id FROM sessions WHERE topic=? AND
      json_extract(data,'$.role')='subchat' AND json_extract(data,'$.residentPage') IS NULL
      AND json_extract(data,'$.archived')=0 ORDER BY json_extract(data,'$.updatedAt') DESC LIMIT 32`).all(topic);
    for (const row of rows) if (!ids.has(row.id)) ids.set(row.id, undefined);
    const list = [], j = this.host.j;
    j.primeSessions(topic, [...ids.keys()].filter(id => !excluded.has(id)));
    for (const [sessionId,provenance] of ids) {
      if (excluded.has(sessionId)) continue;
      const s = j.session({topicId:topic,sessionId});
      if (s.role !== "subchat" || s.residentPage || s.archived ||
          !j.roleDirectory?.get(s.roleId || "general")?.available) continue;
      const value = this.describe(s);
      value.provenance = provenance || (c?.runId && value.runIds?.includes(c.runId) ? "关联此任务" : undefined);
      list.push(value);
    }
    return list.sort((a,b)=>Number(!!b.provenance)-Number(!!a.provenance)).slice(0,25);
  }
  collaborate(s, request) {
    const ref = this.turn(s.sessionId,s.turnId);
    const r = ref && this.room(s.topicId,ref.room);
    const candidates = this.candidates(s.topicId,r?.page,r);
    const eligible = candidates.map((t) => {
      const raw = this.host.j.session({ topicId: s.topicId, sessionId: t.sessionId });
      const ratio =
        typeof raw.usage?.ratio === "number" && Number.isFinite(raw.usage.ratio)
          ? Math.round(raw.usage.ratio * 1000) / 1000
          : undefined;
      return {
        targetId: t.sessionId,
        title: t.title,
        role: t.roleName,
        roleId: t.roleId,
        status: t.status,
        ...(t.workerState ? { workerState: t.workerState } : {}),
        ownedByMe: raw.parentSessionId === s.sessionId,
        ...(ratio !== undefined ? { contextUsageRatio: ratio } : {}),
        ...(t.currentRunId ? { currentRunId: t.currentRunId } : {}),
        ...(t.artifactRefs?.length ? { artifactRefs: t.artifactRefs } : {}),
        ...(t.updatedAt ? { updatedAt: t.updatedAt } : {}),
        ...(t.provenance ? { evidence: t.provenance } : {}),
      };
    });
    if (r && s.residentPage) eligible.push({targetId:this.host.j.bot(s.topicId).homeChatId, title:"课题 Bot"});
    if (request.action === "lookup") return { candidates:eligible };
    if (!r || !receiver(s) || ref.kind === "consult" || !["invite","consult"].includes(request.action))
      return {status:"unavailable",message:"请在当前工作页面发起协作，或直接提出独立执行建议。"};
    const target = eligible.find(t=>t.targetId===request.targetId);
    if (!target) throw Error("该成员不可用");
    const question = checked(request.question,4000,request.action==="invite");
    const proposal = {action:request.action,targetId:target.targetId,question};
    this.host.j.message(s,{type:"notice",proposal,
      text:(request.action==="invite"?"邀请":"询问")+" · "+target.title});
    return {status:"proposed",message:"建议已显示，用户确认以后才会联系对方。"};
  }
  member(bot, sessionId, page) {
    const j = this.host.j;
    const s = j.session({topicId:bot.topicId,sessionId});
    if (s.role === "worker" || (s.residentPage && s.residentPage !== page)) throw Error("请在所属工作页面操作");
    return s;
  }
  describe(s) {
    const { sessionId,topicId,title,role,roleId,roleName,roleIcon,residentPage,archived,
      provider,model,profileId,effort,permission,workMode,status,workerState,pendingCount,queuedCount,
      seq,updatedAt,generation,runIds,currentRunId,artifactRefs } = this.host.j.public(s);
    // 不把其他会话的最近消息、私有材料、委派原文或原生会话标识带入找人列表。
    return { sessionId,topicId,title,role,roleId,roleName,roleIcon,residentPage,archived,
      provider,model,profileId,effort,permission,workMode,status,workerState,pendingCount,queuedCount,
      seq,updatedAt,generation,runIds,currentRunId,artifactRefs,preview:"",unread:0 };
  }
  // 两个窗口分别翻页，避免一轮密集活动挤走正文和审批。游标只能指向同一讨论。
  window(r, table, before, limit) {
    let key;
    if (before) {
      key = this.db.prepare(`SELECT rowid FROM ${table} WHERE room=? AND message=?`)
        .get(r.id,checked(before,160))?.rowid;
      if (!key) throw Error("原讨论的历史位置已失效");
    }
    return this.db.prepare(`SELECT m.rowid AS n,m.id,m.session,m.data,t.kind,
      CASE WHEN json_extract(m.data,'$.type')='user' THEN t.body END AS body,a.session AS assigned
      FROM ${table} i JOIN messages m ON m.id=i.message
      JOIN page_turns t ON t.room=i.room AND t.session=m.session AND t.turn=json_extract(m.data,'$.turnId')
      LEFT JOIN page_turns a ON a.proposal=i.message
      WHERE i.room=? ${key ? "AND i.rowid<?" : ""} ORDER BY i.rowid DESC LIMIT ?`)
      .all(r.id,...(key?[key]:[]),limit+1);
  }
  // 旧页上的建议按卡片复核，不要求它仍在最新一页。
  proposal(r, id) {
    const row = this.db.prepare(`SELECT m.data,m.session,a.session AS assigned
      FROM page_items i JOIN messages m ON m.id=i.message
      JOIN page_turns t ON t.room=i.room AND t.session=m.session AND t.turn=json_extract(m.data,'$.turnId')
      LEFT JOIN page_turns a ON a.proposal=i.message WHERE i.room=? AND i.message=?`)
      .get(r.id,checked(id,160));
    return row && {...JSON.parse(row.data),sessionId:row.session,assignedId:row.assigned};
  }
  pending(r) {
    return this.db.prepare(`SELECT m.rowid AS n,m.id,m.session,m.data,t.kind
      FROM messages m INDEXED BY page_pending
      JOIN page_turns t ON t.session=m.session AND t.turn=json_extract(m.data,'$.turnId')
      WHERE json_extract(m.data,'$.request.state')='pending' AND t.room=?`).all(r.id);
  }
  history(bot, r, before, result = {}) {
    const body = !before || before.body ? this.window(r,"page_items",before?.body,120) : [];
    const activity = !before || before.activity !== undefined ? this.window(r,"page_activity",before?.activity,240) : [];
    const earlier = {};
    if (body.length>120) {
      body.pop();
      earlier.body = body.at(-1).id;
    }
    // 不让很久以前的工具孤立出现在最新正文前。若此页全是正文，空游标表示下页仍从最新活动开始。
    const overflow = activity.length>240;
    if (overflow) activity.pop();
    if (earlier.body && activity.at(-1)?.n < body.at(-1).n) {
      while (activity.at(-1)?.n < body.at(-1).n) activity.pop();
      earlier.activity = activity.at(-1)?.id ?? before?.activity ?? "";
    } else if (overflow) earlier.activity = activity.at(-1).id;
    if (earlier.body || earlier.activity) {
      result.earlier = earlier;
      result.hasEarlier = true;
    }
    const rows = new Map([...body,...activity].map(row=>[row.id,row]));
    for (const row of this.pending(r)) rows.set(row.id,row);
    return [...rows.values()].sort((a,b)=>a.n-b.n).map(row=>{
      const s = this.member(bot,row.session,r.page);
      const m = this.host.j.publicMessage(s,row.data);
      if (m.type==="user" && !m.steer) m.text = row.body;
      if (overflow && m.id===earlier.activity) m.activityTruncated = true;
      const author = s.role==="home" ? bot.title : s.title;
      // 原会话只有这一条未读、且确实显示了本轮最终回复时才给渲染层已读凭证。
      const readSeq = m.type==="assistant" && m.settled && s.status==="idle" && s.unread===1 &&
        m.turnId===s.turnId ? s.seq : undefined;
      return {...m, order:row.n, readSeq, author:row.kind==="consult"?"私询 · "+author:author,
        sessionId:row.session,assignedId:row.assigned||undefined};
    });
  }
  // 从聊天打开材料时，仅在未建群的初始视图预览来源会话，不能把旧私聊写进新讨论。
  originMessages(s, bot) {
    return this.db.prepare(`SELECT m.data FROM (SELECT id,data,rowid AS n FROM messages
      WHERE session=? ORDER BY rowid DESC LIMIT 12) m
      WHERE NOT EXISTS (SELECT 1 FROM page_items i WHERE i.message=m.id) ORDER BY m.n DESC`)
      .all(s.sessionId).reverse().map(row=>JSON.parse(row.data))
      .filter(m=>m.type==="user" || m.type==="assistant")
      .map(({id,type,createdAt,text,turnId})=>({id,type,createdAt,text,turnId,sessionId:s.sessionId,
        author:s.role==="home"?bot.title:s.title}));
  }
  view(bot, page, c, r, originId, before) {
    const {j} = this.host, topicId = bot.topicId;
    const origin = !r && originId ? this.member(bot,originId,page) : null;
    const resident = !r && !origin && this.db.prepare(
      "SELECT id FROM sessions WHERE topic=? AND json_extract(data,'$.residentPage')=?"
    ).get(topicId,page);
    const activeId = r?.active || origin?.sessionId || resident?.id || (page==="files" ? bot.homeChatId : undefined);
    const members = new Set(r?.members || (activeId?[activeId]:[]));
    const get = id=>{
      const session = this.member(bot,id,page);
      const item = this.describe(session);
      if (r && session.status!=="idle" && this.turn(id,session.turnId)?.room===r.id)
        item.activeTurnId = session.turnId;
      return item.role==="home" ? {...item,title:bot.title} : item;
    };
    const related = this.recent(topicId,page,c.key);
    const history = {};
    const messages = r ? this.history(bot,r,before,history) : origin ? this.originMessages(origin,bot) : [];
    const observers = new Set(messages.map(m=>m.sessionId).filter(id=>!members.has(id)));
    let needsReview;
    const queued = [];
    if (r) {
      const pending = this.db.prepare(`SELECT session,delivery,body FROM page_turns
        WHERE room=? AND turn IS NULL AND kind!='detached' ORDER BY rowid`).all(r.id);
      for (const row of pending) {
        const target = this.member(bot,row.session,page);
        if (!members.has(row.session)) observers.add(row.session);
        const box = target.outbox;
        const index = box?.items.findIndex(x=>x.clientOperationId===row.delivery) ?? -1;
        if (index>=0) {
          queued.push({sessionId:row.session,id:row.delivery,body:row.body,
            once:!!box.paused && index===0 && target.status==="idle"});
          needsReview = box.paused ? "留言已暂停，按原会话顺序逐条发送。" : "留言已排队，等待对方完成当前轮。";
        } else needsReview = "未确认上次请求是否已送达，请先核对原会话。";
      }
    }
    for (const id of members) {
      const s = this.member(bot,id,page);
      if (!s.residentPage || !s.pendingCount) continue;
      const t = this.turn(id,s.turnId);
      if (t && t.room !== r?.id) {
        const other = this.room(topicId,t.room);
        if (other.page===page) for (const row of this.pending(other)) {
          if (row.session!==id) continue;
          const m = j.publicMessage(s,row.data);
          if (m.type==="request") messages.push({...m,sessionId:id,author:s.title,pageSource:other.objectTitle || other.title});
        }
      }
    }
    if (messages.some(m=>m.delivery==="unknown" || m.delivery==="stored"))
      needsReview = "有消息尚未确认投递，请核对原消息，系统不会自动重发。";
    const candidates = this.candidates(topicId,page,c,members);
    if (!members.has(bot.homeChatId)) candidates.push(get(bot.homeChatId));
    const pageRole = page.startsWith("plugin:") && j.roleDirectory?.get(page.slice(7));
    const defaultName = page==="tasks"?"任务助手":page==="files"?bot.title:pageRole?.name || "页面助手";
    return { ...history,discussionId:r?.id,version:r?.version||0,activeId,defaultName,homeId:bot.homeChatId,
      members:[...members].map(get),candidates,observers:[...observers].map(get),messages,related,needsReview,queued };
  }
  call(bot, d) {
    const page = d.pageId, c = context(page,d.context);
    const run = () => this.perform(bot,d,page,c);
    if (!mutations.has(d.action)) return run();
    // 同一讨论内只序列化投递。模型的后续回复并不占用这把锁。
    const key = JSON.stringify([bot.topicId,page,c.key]);
    const task = (this.locks.get(key) || Promise.resolve()).catch(()=>{}).then(run);
    this.locks.set(key,task);
    return task.finally(()=>{ if (this.locks.get(key)===task) this.locks.delete(key); });
  }
  async perform(bot, d, page, c) {
    const host = this.host, j = host.j, topicId = bot.topicId;
    const { action, discussionId, originSessionId } = d;
    const targetId = checked(d.targetId,160,true);
    if (host.closed) throw Error("聊天宿主已退出");
    let r = discussionId && this.room(topicId,discussionId);
    if (r && (r.page!==page || r.key!==c.key)) throw Error("引用对象已变化，请回到原讨论");
    const origin = originSessionId ? this.member(bot,originSessionId,page) : null;
    if (origin?.residentPage) throw Error("请从普通对话打开材料");
    if (action==="read" || action==="resume") {
      if (!r && origin && action==="read") {
        const old = this.db.prepare(`SELECT data FROM page_rooms WHERE topic=? AND page=? AND object=?
          AND json_extract(data,'$.origin')=? ORDER BY updated DESC LIMIT 1`).get(topicId,page,c.key,origin.sessionId);
        if (old) r = JSON.parse(old.data);
      }
      return this.view(bot,page,c,r,originSessionId,d.before);
    }
    if (!mutations.has(action)) throw Error("无效的页面操作");
    const delivery = ["send","queue","consult","dispatch"].includes(action);
    const op = delivery ? checked(d.clientOperationId,140) : null;
    const hash = fingerprint([page,c,action,discussionId,originSessionId,targetId,d.messageId,d.text]);
    if (op) {
      const prev = this.db.prepare("SELECT * FROM page_turns WHERE topic=? AND op=?").get(topicId,op);
      if (prev) {
        if (prev.hash!==hash) throw Error("重复操作对应的材料已经不同");
        return this.view(bot,page,c,this.room(topicId,prev.room));
      }
    }
    if (r && d.version!==r.version) throw Error("讨论成员或接话人已变更，请刷新后核对");
    const resolve = id => this.member(bot,checked(id,160),page);
    if (action==="cancelQueue" || action==="sendNext" || action==="dismiss") {
      const s = resolve(targetId), id = checked(d.messageId,160);
      const entry = r && this.db.prepare("SELECT turn FROM page_turns WHERE room=? AND session=? AND delivery=?")
        .get(r.id,targetId,id);
      if (!entry) throw Error("请核对这条留言的来源讨论");
      if (action==="dismiss") {
        if (!entry.turn || id!==s.deliveryOp) throw Error("原消息已处理");
        await host.call("dismissDelivery",{topicId,sessionId:targetId,clientOperationId:id});
      } else {
        const box = s.outbox;
        const index = box?.items.findIndex(x=>x.clientOperationId===id) ?? -1;
        if (entry.turn || index<0 || (action==="sendNext" && (index!==0 || !box.paused)))
          throw Error("留言顺序已变化，请先核对原会话");
        await host.call("queueMessage",{topicId,sessionId:targetId,id,version:box.version,
          clientOperationId:randomUUID(),action:action==="sendNext"?"once":"remove"});
      }
      return this.view(bot,page,c,r);
    }
    if (!r || action==="new") {
      const first = (action!=="new" && origin) || (page==="files" ? resolve(bot.homeChatId) :
        await open(host,bot,{topicId,pageId:page}));
      if (first.archived) throw Error("原会话已归档，仍可回看");
      r = { id:randomUUID(),topic:topicId,page,key:c.key,path:c.path,revision:c.revision,runId:c.runId,objectTitle:c.title,
        title:c.title,origin:first.sessionId,active:first.sessionId,members:[first.sessionId],version:0 };
    }
    const active = resolve(r.active);
    const select = id => {
      const t = resolve(id);
      if (t.archived) throw Error("原会话已归档，可改用其他会话接续");
      if (t.residentPage && !r.members.includes(id)) throw Error("不能邀请其他常驻助手执行");
      if (t.roleId && t.roleId!=="core" && t.roleId!=="general" && !j.roleDirectory?.get(t.roleId)?.available)
        throw Error("该专业已停用，可回看原记录");
      return t;
    };
    if (!delivery) {
      if (action==="switch" || action==="invite") {
        select(targetId);
        if (!r.members.includes(targetId)) {
          if (action==="switch") throw Error("请先邀请该会话");
          r.members.push(targetId);
        }
        if (action==="switch") r.active = targetId;
      } else if (action==="remove") {
        if (!r.members.includes(targetId) || targetId===r.origin) throw Error("保留原接待者");
        r.members = r.members.filter(id=>id!==targetId);
        if (r.active===targetId) r.active = r.origin;
      }
      r.version++;
      this.save(r);
      return this.view(bot,page,c,r);
    }
    let body, to = active, proposal = null;
    if (action==="dispatch") {
      const card = this.proposal(r,d.messageId);
      if (!card?.expertProposal || card.inherited) throw Error("请核对本讨论的委派建议");
      if (card.assignedId) return this.view(bot,page,c,r);
      const parent = resolve(card.sessionId);
      if (!receiver(parent) || !r.members.includes(parent.sessionId)) throw Error("原接待者不在本讨论中");
      const {roleId,task,runId,inputs} = card.expertProposal;
      proposal = card.id;
      body = task;
      const created = await host.call("createSession",{
        topicId,roleId,assignment:task,requestId:proposal,parentSessionId:parent.sessionId,
        title:task.replace(/\s+/g," ").slice(0,36),runId,inputs,
        provider:parent.provider,profileId:parent.profileId,model:parent.model,effort:parent.effort,permission:parent.permission,
      });
      to = select(created.sessionId);
      if (to.residentPage || to.role!=="subchat" || to.proposalId!==proposal ||
          to.roleId!==roleId || to.assignment!==task || to.provider!==parent.provider ||
          to.profileId!==parent.profileId || to.model!==parent.model || to.permission!==(parent.permission||"default") ||
          this.db.prepare("SELECT 1 FROM messages WHERE session=? LIMIT 1").get(to.sessionId))
        throw Error("请核对独立执行会话");
      if (!r.members.includes(to.sessionId)) r.members.push(to.sessionId);
    } else {
      body = checked(d.text,64000);
      if (action==="consult") {
        if (d.messageId) {
          const card = this.proposal(r,d.messageId);
          if (!card?.proposal || card.inherited || card.proposal.action!=="consult" ||
              card.proposal.targetId!==targetId || card.proposal.question!==body)
            throw Error("请核对本讨论的私询建议");
          if (card.assignedId) return this.view(bot,page,c,r);
          proposal = card.id;
        }
        to = select(targetId);
        if (to.sessionId===active.sessionId) throw Error("请选择其他成员");
      } else if (targetId && targetId!==r.active) throw Error("接话人已经变化");
    }
    if (to.archived) throw Error("该会话已归档");
    if (action==="queue" && to.status==="idle") throw Error("当前轮已结束，请直接发送");
    if (action!=="queue" && action!=="consult" && to.status!=="idle") throw Error("对方正在处理其他消息，请稍后再发或选择留言");
    // 不隐式转述其他成员的回复。派工只带已确认的任务与来源，不附带原选段。
    const text = prompt(proposal ? {...c,selection:undefined,detail:undefined} : c,action,body);
    const roomBefore = this.db.prepare("SELECT * FROM page_rooms WHERE id=?").get(r.id);
    if (!roomBefore) r.title = body.replace(/\s+/g," ").slice(0,48);
    r.version++;
    r.revision = c.revision;
    const id = "page-" + op;
    j.transaction(()=>{
      this.save(r);
      this.db.prepare("INSERT INTO page_turns VALUES(?,?,?,?,?,?,?,NULL,?,?)")
        .run(topicId,op,hash,r.id,to.sessionId,action,id,body,proposal);
    });
    try {
      const scope = {topicId,sessionId:to.sessionId,clientOperationId:id,text};
      if (action==="queue" || (action==="consult" && to.status!=="idle")) {
        await host.call("queueMessage",{...scope,action:"add",version:to.outbox?.version||0,turnId:to.turnId});
      } else {
        await host.call("sendMessage",scope);
      }
    } catch (error) {
      // 未开始的投递允许原入口重试。一旦进入会话投递区间，保留回执，绝不隐式再发。
      if (!j.receipt(to,id)) {
        j.transaction(()=>{
          this.db.prepare("DELETE FROM page_turns WHERE topic=? AND op=? AND turn IS NULL").run(topicId,op);
          if (roomBefore) this.save(JSON.parse(roomBefore.data));
          else this.db.prepare("DELETE FROM page_rooms WHERE id=?").run(r.id);
        });
        throw error;
      }
    }
    return this.view(bot,page,c,r);
  }
}
module.exports = { Discussions };
