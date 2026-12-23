import type { QueuedIssue } from "../types.ts";
import { JsonClient, type Fetch } from "./http.ts";

interface ApiIssue {
  key: string;
  rule: string;
  message: string;
  component: string;
  line?: number;
  issueStatus?: string;
}

interface IssuePage {
  paging: { total: number };
  issues: ApiIssue[];
}

export interface IssueWithStatus extends QueuedIssue {
  status: string;
}

export interface PullRequestAnalysis {
  commit: string | null;
  gateStatus: string | null;
}

export interface SonarApi {
  openIssues(rules: readonly string[]): Promise<QueuedIssue[]>;
  /** Null when SonarQube no longer knows the issue. */
  issue(key: string): Promise<IssueWithStatus | null>;
  /** Null until SonarQube has analysed the pull request. */
  pullRequest(prNumber: number): Promise<PullRequestAnalysis | null>;
  countPullRequestIssues(prNumber: number, rule: string): Promise<number>;
  /** The commit of the newest analysis of the main branch. */
  latestMainCommit(): Promise<string | null>;
}

const PAGE_SIZE = 500;
/** SonarQube serves at most 10,000 issues for one search. */
const MAX_PAGES = 20;
const OPEN_STATUSES = "OPEN,CONFIRMED";

export function isOpen(status: string): boolean {
  return OPEN_STATUSES.split(",").includes(status);
}

export class SonarClient implements SonarApi {
  private readonly http: JsonClient;
  private readonly projectKey: string;
  private readonly organization: string | null;

  constructor(options: { baseUrl: string; organization?: string | null; projectKey: string; token: string; fetch?: Fetch }) {
    this.projectKey = options.projectKey;
    this.organization = options.organization ?? null;
    this.http = new JsonClient({
      baseUrl: options.baseUrl,
      headers: { authorization: `Bearer ${options.token}` },
      ...(options.fetch === undefined ? {} : { fetch: options.fetch })
    });
  }

  async openIssues(rules: readonly string[]): Promise<QueuedIssue[]> {
    const found: QueuedIssue[] = [];
    for (let page = 1; page <= MAX_PAGES; page += 1) {
      const result = await this.search({
        rules: rules.join(","),
        issueStatuses: OPEN_STATUSES,
        s: "FILE_LINE",
        ps: String(PAGE_SIZE),
        p: String(page)
      });
      found.push(...result.issues.map((issue) => this.toIssue(issue)));
      if (page * PAGE_SIZE >= result.paging.total) break;
    }
    return found;
  }

  async issue(key: string): Promise<IssueWithStatus | null> {
    const result = await this.search({ issues: key });
    const match = result.issues.find((issue) => issue.key === key);
    return match === undefined ? null : { ...this.toIssue(match), status: match.issueStatus ?? "UNKNOWN" };
  }

  async pullRequest(prNumber: number): Promise<PullRequestAnalysis | null> {
    const result = await this.http.get<{
      pullRequests: { key: string; commit?: { sha?: string }; status?: { qualityGateStatus?: string } }[];
    }>("/api/project_pull_requests/list", { project: this.projectKey });
    const match = result.pullRequests.find((entry) => entry.key === String(prNumber));
    if (match === undefined) return null;
    return { commit: match.commit?.sha ?? null, gateStatus: match.status?.qualityGateStatus ?? null };
  }

  async countPullRequestIssues(prNumber: number, rule: string): Promise<number> {
    const result = await this.search({
      pullRequest: String(prNumber),
      rules: rule,
      issueStatuses: OPEN_STATUSES,
      ps: "1"
    });
    return result.paging.total;
  }

  async latestMainCommit(): Promise<string | null> {
    const result = await this.http.get<{ analyses: { revision?: string }[] }>("/api/project_analyses/search", {
      project: this.projectKey,
      ps: "1"
    });
    return result.analyses[0]?.revision ?? null;
  }

  private search(query: Record<string, string>): Promise<IssuePage> {
    const scope: Record<string, string> = this.organization === null ? {} : { organization: this.organization };
    return this.http.get<IssuePage>("/api/issues/search", { ...scope, componentKeys: this.projectKey, ...query });
  }

  private toIssue(issue: ApiIssue): QueuedIssue {
    return {
      key: issue.key,
      rule: issue.rule,
      message: issue.message,
      file: issue.component.slice(issue.component.indexOf(":") + 1),
      line: issue.line ?? null
    };
  }
}
