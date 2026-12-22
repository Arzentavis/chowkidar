import {
  OMEGA_HANDOFF_TOOL_NAME,
  type JsonObject,
  type Message,
  type ModelProvider,
  type ModelRequest,
  type ModelResponse
} from "@future-agi/omega-core";

/*
 * Omega asks a model what each agent does next. Chowkidar's agents must not guess, so this "model" is plain code:
 * call the agent's own tool, then hand off to the next agent or finish. No request leaves this process.
 */

export type Job = "poll" | "issue" | "report";

/** What every Chowkidar tool returns to the agent that called it. */
export interface ToolReply {
  say: string;
  /** Hands this to the next agent in the team. Without it the agent is finished. */
  handoff?: JsonObject;
  /** The work could not be done now. The job is parked, and the tool is called again when it resumes. */
  retry?: boolean;
  /** The work failed. The agent's run fails with this text. */
  error?: string;
}

const TOOLS: Readonly<Record<string, Partial<Record<Job, string>>>> = {
  scout: { poll: "scout_poll_sonar", issue: "scout_take_issue" },
  fixer: { issue: "fixer_fix_issue" },
  verifier: { issue: "verifier_judge_issue" },
  reporter: { issue: "reporter_record_result", report: "reporter_write_report" },
  chowkidar: { issue: "chowkidar_run_team" }
};

function textOf(message: Message | undefined): string {
  if (message === undefined) return "";
  if (typeof message.content === "string") return message.content;
  return message.content.map((part) => ("text" in part && typeof part.text === "string" ? part.text : "")).join("");
}

function parseObject(text: string): JsonObject {
  try {
    const value: unknown = JSON.parse(text);
    if (typeof value === "object" && value !== null && !Array.isArray(value)) return value as JsonObject;
  } catch {
    // Reported below, with the text itself.
  }
  throw new Error(`Expected a JSON object, got: ${text.slice(0, 300)}`);
}

/** The job comes either straight from the queue, or as the payload of the handoff that started this agent. */
function briefOf(request: ModelRequest): { job: Job; issueKey: string } {
  const input = parseObject(textOf(request.messages.find((message) => message.role === "user")));
  const brief = (input.payload ?? input) as JsonObject;
  return { job: brief.job as Job, issueKey: typeof brief.issueKey === "string" ? brief.issueKey : "" };
}

function callTool(request: ModelRequest): ModelResponse {
  const { job, issueKey } = briefOf(request);
  const name = TOOLS[request.agent.id]?.[job];
  if (name === undefined) throw new Error(`Agent ${request.agent.id} has no tool for the job "${job}".`);
  const input: JsonObject = job === "issue" ? { issueKey } : {};
  return { content: "", toolCalls: [{ id: `${request.agent.id}-${request.messages.length}`, name, arguments: input }] };
}

function nextMove(request: ModelRequest): ModelResponse {
  const last = request.messages.findLast((message) => message.role === "tool");
  if (last === undefined) return callTool(request);
  const reply = parseObject(textOf(last)) as unknown as ToolReply;
  if (reply.retry === true) return callTool(request);
  if (typeof reply.say !== "string") throw new Error(reply.error ?? `The tool of ${request.agent.id} failed.`);
  if (reply.handoff === undefined) return { content: reply.say };
  const target = request.agent.handoffs?.[0];
  if (target === undefined) throw new Error(`Agent ${request.agent.id} has nobody to hand off to.`);
  const handoff = { agent: target, reason: reply.say, payload: reply.handoff };
  return { content: "", toolCalls: [{ id: `${request.agent.id}-handoff`, name: OMEGA_HANDOFF_TOOL_NAME, arguments: handoff }] };
}

export const rulesProvider: ModelProvider = {
  id: "chowkidar-rules",
  supports: ["text"],
  generate: (request) => Promise.resolve().then(() => nextMove(request))
};
