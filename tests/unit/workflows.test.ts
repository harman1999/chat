import { describe, expect, it } from "vitest";
import { chooseSteps, conditionsHold, dayIn, headerNameProblem, hideUrls, pickPath, TOKEN_PATH, usesReply, eventText, matches, nextRun, render, validTime, validTimeZone, type WorkflowEvent } from "../../server/lib/workflows";

const message = (text: string, channelId = "c1", userId = "u1"): WorkflowEvent => ({ kind: "message", workspaceId: "w", channelId, channelName: "ops", text, userName: "Ada", userId });
const moved = (columnId = "col1", channelId = "c1"): WorkflowEvent => ({ kind: "card_moved", workspaceId: "w", channelId, channelName: "ops", columnId, columnName: "Done", cardTitle: "Ship it", userName: "Ada", userId: "u1" });
const joined = (channelId = "c1", userId = "u2"): WorkflowEvent => ({ kind: "member_joined", workspaceId: "w", channelId, channelName: "ops", userName: "Bo", userId });
const reacted = (emoji = "👍", text = "Release notes", channelId = "c1", userId = "u3"): WorkflowEvent => ({ kind: "reaction", workspaceId: "w", channelId, channelName: "ops", emoji, text, userName: "Cy", userId });

describe("matches", () => {
  it("finds a keyword anywhere in a message, ignoring case, in its own channel only", () => {
    const trigger = { type: "message_keyword", channelId: "c1", keyword: "Deploy" } as const;
    expect(matches(trigger, message("we should DEPLOY now"))).toBe(true);
    expect(matches(trigger, message("nothing here"))).toBe(false);
    expect(matches(trigger, message("deploy", "c2"))).toBe(false);
    expect(matches(trigger, moved())).toBe(false);
  });
  it("matches a card moved to its column, in its channel", () => {
    const trigger = { type: "card_moved", channelId: "c1", columnId: "col1" } as const;
    expect(matches(trigger, moved())).toBe(true);
    expect(matches(trigger, moved("col2"))).toBe(false);
    expect(matches(trigger, moved("col1", "c2"))).toBe(false);
    expect(matches(trigger, message("col1"))).toBe(false);
  });
});

describe("render", () => {
  it("fills the placeholders", () => {
    expect(render("{{user}} moved {{card}} to {{column}} in #{{channel}}", moved())).toBe("Ada moved Ship it to Done in #ops");
    expect(render("{{ user }} said: {{text}}", message("  hello \n  there "))).toBe("Ada said: hello there");
  });
  it("leaves unknown placeholders alone, empties ones that do not apply, and never fills in what it inserted", () => {
    expect(render("{{nope}} [{{card}}]", message("x"))).toBe("{{nope}} []");
    expect(render("said: {{text}}", message("{{user}} {{channel}}"))).toBe("said: {{user}} {{channel}}");
  });
  it("shortens a very long message", () => {
    expect(render("{{text}}", message("a".repeat(1000))).length).toBe(300);
  });
});

describe("the trigger for someone joining", () => {
  it("fires for a join in its own channel, and for nothing else", () => {
    const trigger = { type: "member_joined", channelId: "c1" } as const;
    expect(matches(trigger, joined())).toBe(true);
    expect(matches(trigger, joined("c2"))).toBe(false);
    expect(matches(trigger, message("joined"))).toBe(false);
    expect(matches({ type: "message_keyword", channelId: "c1", keyword: "x" }, joined())).toBe(false);
  });
});

describe("the trigger for a reaction", () => {
  it("fires for any reaction in its channel, or only for the emoji it names", () => {
    const any = { type: "reaction_added", channelId: "c1" } as const;
    const thumbs = { type: "reaction_added", channelId: "c1", emoji: "👍" } as const;
    const custom = { type: "reaction_added", channelId: "c1", emoji: ":party:" } as const;
    expect(matches(any, reacted("🎉"))).toBe(true);
    expect(matches(thumbs, reacted("👍"))).toBe(true);
    expect(matches(thumbs, reacted("🎉"))).toBe(false);
    expect(matches(custom, reacted(":party:"))).toBe(true);
    expect(matches(custom, reacted("party"))).toBe(false); // the emoji exactly as reacted
    expect(matches(any, reacted("👍", "x", "c2"))).toBe(false);
    expect(matches(any, message("👍"))).toBe(false);
  });
});

describe("conditions", () => {
  it("hold when there are none", () => {
    expect(conditionsHold([], message("anything"))).toBe(true);
  });

  it("look at the text (any case): of a message, of the message reacted to, of a card's title — and a join has none", () => {
    expect(eventText(message("Hello"))).toBe("Hello");
    expect(eventText(reacted("👍", "Release notes"))).toBe("Release notes");
    expect(eventText(moved())).toBe("Ship it");
    expect(eventText(joined())).toBe("");
    expect(conditionsHold([{ type: "text_contains", value: "URGENT" }], message("this is urgent"))).toBe(true);
    expect(conditionsHold([{ type: "text_contains", value: "urgent" }], message("calm"))).toBe(false);
    expect(conditionsHold([{ type: "text_excludes", value: "test" }], message("a TEST run"))).toBe(false);
    expect(conditionsHold([{ type: "text_excludes", value: "test" }], message("real run"))).toBe(true);
    expect(conditionsHold([{ type: "text_contains", value: "notes" }], reacted())).toBe(true);
    expect(conditionsHold([{ type: "text_contains", value: "ship" }], moved())).toBe(true);
  });

  it("look at who did it: wrote, reacted, moved or joined", () => {
    expect(conditionsHold([{ type: "person_is", userId: "u1" }], message("x", "c1", "u1"))).toBe(true);
    expect(conditionsHold([{ type: "person_is", userId: "u1" }], message("x", "c1", "u9"))).toBe(false);
    expect(conditionsHold([{ type: "person_is_not", userId: "u1" }], message("x", "c1", "u1"))).toBe(false);
    expect(conditionsHold([{ type: "person_is_not", userId: "u1" }], joined("c1", "u2"))).toBe(true);
    expect(conditionsHold([{ type: "person_is", userId: "u3" }], reacted())).toBe(true);
  });

  it("all have to hold", () => {
    const both = [{ type: "text_contains", value: "ship" }, { type: "person_is", userId: "u1" }] as const;
    expect(conditionsHold([...both], message("ship it", "c1", "u1"))).toBe(true);
    expect(conditionsHold([...both], message("ship it", "c1", "u2"))).toBe(false);
    expect(conditionsHold([...both], message("hold it", "c1", "u1"))).toBe(false);
  });
});

describe("templates for the new events", () => {
  it("fill {{emoji}} and, for a reaction, {{text}} with the message reacted to — and a join has neither", () => {
    expect(render("{{user}} reacted {{emoji}} to “{{text}}” in #{{channel}}", reacted("🎉", "Release  notes"))).toBe("Cy reacted 🎉 to “Release notes” in #ops");
    expect(render("welcome {{user}} to #{{channel}}{{text}}{{emoji}}", joined())).toBe("welcome Bo to #ops");
    expect(render("{{emoji}}", message("x"))).toBe("");
  });

  it("never fills in what was filled in, so a person's name or text cannot add placeholders", () => {
    expect(render("{{text}}", reacted("👍", "{{user}} {{emoji}}"))).toBe("{{user}} {{emoji}}");
  });
});

describe("schedules", () => {
  const at = (iso: string) => new Date(iso);
  const sched = (every: "hour" | "day" | "weekday" | "week", time: string, timeZone = "UTC", weekday?: number) => ({ type: "schedule" as const, every, time, timeZone, ...(weekday === undefined ? {} : { weekday }) });

  it("hourly: the next time the minutes match, never the moment it is", () => {
    expect(nextRun(sched("hour", "00:15"), at("2026-12-10T09:10:00Z")).toISOString()).toBe("2026-12-10T09:15:00.000Z");
    expect(nextRun(sched("hour", "00:15"), at("2026-12-10T09:15:00Z")).toISOString()).toBe("2026-12-10T10:15:00.000Z");
    expect(nextRun(sched("hour", "00:15"), at("2026-12-10T09:59:59Z")).toISOString()).toBe("2026-12-10T10:15:00.000Z");
  });

  it("daily: today if it is still ahead, else tomorrow, by the clocks of the zone", () => {
    expect(nextRun(sched("day", "09:30"), at("2026-12-10T08:00:00Z")).toISOString()).toBe("2026-12-10T09:30:00.000Z");
    expect(nextRun(sched("day", "09:30"), at("2026-12-10T09:30:00Z")).toISOString()).toBe("2026-12-11T09:30:00.000Z");
    // Asia/Kolkata is UTC+5:30 with no daylight saving: 09:30 there is 04:00 UTC
    expect(nextRun(sched("day", "09:30", "Asia/Kolkata"), at("2026-12-10T03:00:00Z")).toISOString()).toBe("2026-12-10T04:00:00.000Z");
    // New York in December is UTC-5
    expect(nextRun(sched("day", "09:00", "America/New_York"), at("2026-12-10T12:00:00Z")).toISOString()).toBe("2026-12-10T14:00:00.000Z");
  });

  it("follows daylight saving: 09:00 in London is 08:00 UTC in summer and 09:00 in winter", () => {
    expect(nextRun(sched("day", "09:00", "Europe/London"), at("2026-07-01T00:00:00Z")).toISOString()).toBe("2026-07-01T08:00:00.000Z");
    expect(nextRun(sched("day", "09:00", "Europe/London"), at("2026-12-01T00:00:00Z")).toISOString()).toBe("2026-12-01T09:00:00.000Z");
    // the day the clocks go back (2026-10-25): still once, at 09:00 local
    expect(nextRun(sched("day", "09:00", "Europe/London"), at("2026-10-25T00:00:00Z")).toISOString()).toBe("2026-10-25T09:00:00.000Z");
  });

  it("weekdays skip the weekend; weekly keeps to one day (0 = Sunday)", () => {
    // 2026-12-11 is a Friday
    expect(nextRun(sched("weekday", "09:00"), at("2026-12-11T10:00:00Z")).toISOString()).toBe("2026-12-14T09:00:00.000Z"); // Monday
    expect(nextRun(sched("weekday", "09:00"), at("2026-12-11T08:00:00Z")).toISOString()).toBe("2026-12-11T09:00:00.000Z");
    expect(nextRun(sched("week", "09:00", "UTC", 1), at("2026-12-10T00:00:00Z")).toISOString()).toBe("2026-12-14T09:00:00.000Z");
    expect(nextRun(sched("week", "09:00", "UTC", 0), at("2026-12-10T00:00:00Z")).toISOString()).toBe("2026-12-13T09:00:00.000Z");
    // a week to the same day, when today's time has passed
    expect(nextRun(sched("week", "09:00", "UTC", 4), at("2026-12-10T09:00:00Z")).toISOString()).toBe("2026-12-17T09:00:00.000Z");
  });

  it("every N minutes: on the clock (:00, :15, …), strictly after now, in any zone", () => {
    const every = (interval: number, timeZone = "UTC") => ({ type: "schedule" as const, every: "minutes" as const, interval, time: "00:00", timeZone });
    expect(nextRun(every(15), at("2026-12-10T09:07:30Z")).toISOString()).toBe("2026-12-10T09:15:00.000Z");
    expect(nextRun(every(15), at("2026-12-10T09:15:00Z")).toISOString()).toBe("2026-12-10T09:30:00.000Z");
    expect(nextRun(every(5), at("2026-12-10T09:59:59Z")).toISOString()).toBe("2026-12-10T10:00:00.000Z");
    expect(nextRun(every(30), at("2026-12-10T23:45:00Z")).toISOString()).toBe("2026-12-11T00:00:00.000Z");
    expect(nextRun(every(10, "Asia/Kolkata"), at("2026-12-10T09:01:00Z")).toISOString()).toBe("2026-12-10T09:10:00.000Z");
  });

  it("the day in the zone is the zone's day, not UTC's", () => {
    expect(dayIn(at("2026-12-10T23:30:00Z"), "Asia/Kolkata")).toBe("2026-12-11");
    expect(dayIn(at("2026-12-10T23:30:00Z"), "UTC")).toBe("2026-12-10");
  });

  it("knows good and bad times and zones", () => {
    expect(validTime("09:30")).toBe(true);
    expect(validTime("24:00")).toBe(false);
    expect(validTime("9:30")).toBe(false);
    expect(validTimeZone("Europe/London")).toBe(true);
    expect(validTimeZone("Mars/Olympus")).toBe(false);
  });

  it("is never started by something said in a channel, and a webhook's text is what the text conditions and {{text}} see", () => {
    const message = { kind: "message" as const, workspaceId: "w", channelId: "c1", channelName: "general", text: "hello", userName: "Ann", userId: "u1" };
    expect(matches(sched("day", "09:00"), message)).toBe(false);
    expect(matches({ type: "webhook" }, message)).toBe(false);
    const hook = { kind: "webhook" as const, workspaceId: "w", channelId: "" as const, channelName: "" as const, userName: "" as const, userId: "" as const, text: "Build FAILED on main", date: "2026-12-10" };
    expect(conditionsHold([{ type: "text_contains", value: "failed" }], hook)).toBe(true);
    expect(conditionsHold([{ type: "text_excludes", value: "failed" }], hook)).toBe(false);
    expect(render("{{date}}: {{text}}", hook)).toBe("2026-12-10: Build FAILED on main");
    expect(render("{{date}}", { ...hook, kind: "schedule" } as never)).toBe("2026-12-10");
    expect(render("{{date}}", message)).toBe("");
  });
});

describe("which steps a workflow does (chooseSteps)", () => {
  const post = (text: string) => ({ type: "post_message" as const, channelId: "c2", text });
  const flow = {
    conditions: [{ type: "text_contains" as const, value: "paid" }],
    actions: [post("main")],
    branches: [
      { conditions: [{ type: "text_contains" as const, value: "late" }], actions: [post("late")] },
      { conditions: [{ type: "text_contains" as const, value: "refund" }, { type: "person_is" as const, userId: "u1" }], actions: [post("refund")] },
    ],
    else_actions: [post("rest")],
  };
  const texts = (event: WorkflowEvent) => chooseSteps(flow, event)?.steps.map((step) => (step.type === "post_message" ? step.text : "?"));

  it("does the main steps when the main conditions hold, whatever else would", () => {
    expect(texts(message("paid but late"))).toEqual(["main"]);
    expect(chooseSteps(flow, message("paid"))).toMatchObject({ did: "", label: "" });
  });

  it("then the first branch that holds, in order, and says which", () => {
    expect(texts(message("it is late and a refund"))).toEqual(["late"]); // both would hold; the first wins
    expect(chooseSteps(flow, message("so late"))).toMatchObject({ did: "“otherwise if” branch 1", label: "Otherwise if 1" });
    expect(texts(message("a refund please", "c1", "u1"))).toEqual(["refund"]); // all of a branch's conditions have to hold
    expect(chooseSteps(flow, message("a refund please", "c1", "u1"))?.label).toBe("Otherwise if 2");
  });

  it("then the otherwise steps, and nothing when there are none", () => {
    expect(texts(message("a refund please", "c1", "u9"))).toEqual(["rest"]); // the person condition fails
    expect(chooseSteps(flow, message("nothing"))).toMatchObject({ did: "the “otherwise” steps", label: "Otherwise" });
    expect(chooseSteps({ ...flow, else_actions: [] }, message("nothing"))).toBeNull();
  });

  it("a workflow with no branches behaves as it did", () => {
    const old = { conditions: flow.conditions, actions: flow.actions, else_actions: flow.else_actions };
    expect(chooseSteps(old, message("paid"))?.steps).toEqual(flow.actions);
    expect(chooseSteps(old, message("x"))?.steps).toEqual(flow.else_actions);
    expect(chooseSteps({ conditions: [], actions: flow.actions }, message("anything"))?.steps).toEqual(flow.actions);
  });
});

describe("login headers on an outside step", () => {
  it("refuses names the system sets, or that are not plain header names", () => {
    for (const name of ["Authorization", "X-Api-Key", "api-key", "X-Custom-1"]) expect(headerNameProblem(name), name).toBeNull();
    for (const name of ["Host", "HOST", "Content-Type", "content-length", "Cookie", "User-Agent", "X-Helix-Signature", "x-helix-anything", "Proxy-Authorization", "Sec-Fetch-Mode", "X-Forwarded-For", "Connection", "Transfer-Encoding"]) expect(headerNameProblem(name), name).not.toBeNull();
    for (const name of ["", "has space", "with:colon", "ünï", "x".repeat(41)]) expect(headerNameProblem(name), name).not.toBeNull();
  });

  it("shows no value when listed", () => {
    const [step] = hideUrls([{ type: "call_url", url: "https://h.example/secret", text: "t", headers: [{ name: "Authorization", value: "sealed-or-not" }] }]);
    expect(JSON.stringify(step)).not.toContain("sealed-or-not");
    expect(step).toMatchObject({ url: "https://h.example/(hidden)", headers: [{ name: "Authorization", value: "(hidden)" }] });
  });
});

describe("using what a service answered ({{reply}})", () => {
  const event = message("hi {{reply}} there"); // a message whose own text tries to add a placeholder
  const json = { text: '{"id": 7, "title": "Buy milk", "tags": ["a", "b"], "owner": {"name": "Sam"}, "nothing": null, "n": 3.5, "ok": true}', json: { id: 7, title: "Buy milk", tags: ["a", "b"], owner: { name: "Sam" }, nothing: null, n: 3.5, ok: true } };

  it("fills the whole answer, or a field of a JSON one by its path", () => {
    expect(render("got: {{reply}}", event, { text: "pong" })).toBe("got: pong");
    expect(render("{{reply.title}} #{{reply.id}} by {{reply.owner.name}} ({{ reply.tags.1 }}) {{reply.n}} {{reply.ok}}", event, json)).toBe("Buy milk #7 by Sam (b) 3.5 true");
    expect(render("{{reply.owner}}", event, json)).toBe('{"name":"Sam"}'); // an object comes as JSON text
  });

  it("is empty when there is no answer, or no such field, or the answer is not JSON", () => {
    expect(render("[{{reply}}]", event)).toBe("[]");
    expect(render("[{{reply.missing}}][{{reply.nothing}}][{{reply.owner.nope.deeper}}][{{reply.tags.9}}][{{reply.title.deeper}}]", event, json)).toBe("[][][][][]");
    expect(render("[{{reply.title}}]", event, { text: "plain words" })).toBe("[]");
    expect(render("[{{reply.__proto__}}][{{reply.constructor}}][{{reply.toString}}]", event, json)).toBe("[][][]"); // only the answer's own fields
  });

  it("keeps an answer to one short line, and cannot ping anyone or add placeholders", () => {
    expect(render("{{reply}}", event, { text: "line one\n\n  line   two" })).toBe("line one line two");
    expect(render("{{reply}}", event, { text: "x".repeat(900) })).toHaveLength(500);
    const pinged = render("{{reply}}", event, { text: "ask @alice and @bob" });
    expect(pinged).not.toMatch(/@[a-z]/); // no "@name" a mention could be read from
    expect(pinged.replace(/\u200b/g, "")).toBe("ask @alice and @bob"); // and nothing else changed
    expect(render("{{reply}}", event, { text: "{{user}} and {{text}}" })).toBe("{{user}} and {{text}}"); // not filled in again
    expect(render("{{text}}", message("{{reply}}"), { text: "secret answer" })).toBe("{{reply}}"); // nor can a message reach the answer
  });

  it("knows which text uses the answer", () => {
    for (const t of ["{{reply}}", "a {{ reply }} b", "{{reply.x}}", "{{reply.a.0}}"]) expect(usesReply(t), t).toBe(true);
    for (const t of ["{{text}}", "reply", "{{replyx}}", "{{user}}"]) expect(usesReply(t), t).toBe(false);
  });
});

describe("finding a token in a login's answer", () => {
  const answer = { access_token: "abc", data: { token: "deep", list: [{ t: "first" }, { t: "second" }] }, n: 7, empty: "", nothing: null };
  it("follows a dotted path through the answer's own fields", () => {
    expect(pickPath(answer, "access_token")).toBe("abc");
    expect(pickPath(answer, "data.token")).toBe("deep");
    expect(pickPath(answer, "data.list.1.t")).toBe("second");
    expect(pickPath(answer, "n")).toBe(7);
  });
  it("finds nothing for a missing field, a non-object, or anything inherited", () => {
    for (const path of ["missing", "data.nope", "access_token.deeper", "data.list.9.t", "__proto__", "constructor", "data.__proto__.x", "toString"]) expect(pickPath(answer, path), path).toBeUndefined();
    expect(pickPath(undefined, "a")).toBeUndefined();
    expect(pickPath("text", "a")).toBeUndefined();
    expect(pickPath(null, "a")).toBeUndefined();
  });
  it("accepts only plain dotted names as a token path", () => {
    for (const ok of ["access_token", "data.token", "a-b.c_d.0"]) expect(TOKEN_PATH.test(ok), ok).toBe(true);
    for (const bad of ["", "a..b", ".a", "a.", "a b", "a[0]", "a/b", "$.a"]) expect(TOKEN_PATH.test(bad), bad).toBe(false);
  });
});

