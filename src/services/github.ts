import { HttpError, JsonClient, type Fetch } from "./http.ts";

export interface PullRequest {
  number: number;
  url: string;
  state: "open" | "closed";
  merged: boolean;
  headSha: string;
  mergeSha: string | null;
}

export interface NewPullRequest {
  branch: string;
  base: string;
  title: string;
  body: string;
}

export type MergeResult = { status: "merged"; sha: string } | { status: "blocked"; message: string };

export interface GitHubApi {
  findPullRequest(branch: string): Promise<PullRequest | null>;
  createPullRequest(input: NewPullRequest): Promise<PullRequest>;
  pullRequest(prNumber: number): Promise<PullRequest>;
  /** Squash-merges the pull request, but only while its head is still the commit that was verified. */
  merge(prNumber: number, headSha: string, title: string, message: string): Promise<MergeResult>;
  closePullRequest(prNumber: number, comment: string): Promise<void>;
  deleteBranch(branch: string): Promise<void>;
}

interface ApiPullRequest {
  number: number;
  html_url: string;
  state: "open" | "closed";
  merged_at: string | null;
  merge_commit_sha: string | null;
  head: { sha: string };
}

function toPullRequest(api: ApiPullRequest): PullRequest {
  const merged = api.merged_at !== null;
  return {
    number: api.number,
    url: api.html_url,
    state: api.state,
    merged,
    headSha: api.head.sha,
    // Before a merge GitHub puts a test-merge commit in this field, so it only counts once merged.
    mergeSha: merged ? api.merge_commit_sha : null
  };
}

export class GitHubClient implements GitHubApi {
  private readonly http: JsonClient;
  private readonly repo: string;
  private readonly owner: string;

  constructor(options: { repository: string; token: string; fetch?: Fetch }) {
    this.repo = `/repos/${options.repository}`;
    this.owner = options.repository.split("/")[0] ?? "";
    this.http = new JsonClient({
      baseUrl: "https://api.github.com",
      headers: {
        authorization: `Bearer ${options.token}`,
        "x-github-api-version": "2022-11-28",
        "user-agent": "chowkidar"
      },
      ...(options.fetch === undefined ? {} : { fetch: options.fetch })
    });
  }

  async findPullRequest(branch: string): Promise<PullRequest | null> {
    const found = await this.http.get<ApiPullRequest[]>(`${this.repo}/pulls`, {
      head: `${this.owner}:${branch}`,
      state: "all"
    });
    return found[0] === undefined ? null : toPullRequest(found[0]);
  }

  async createPullRequest(input: NewPullRequest): Promise<PullRequest> {
    const { branch, ...rest } = input;
    return toPullRequest(await this.http.send<ApiPullRequest>("POST", `${this.repo}/pulls`, { ...rest, head: branch }));
  }

  async pullRequest(prNumber: number): Promise<PullRequest> {
    return toPullRequest(await this.http.get<ApiPullRequest>(`${this.repo}/pulls/${prNumber}`));
  }

  async merge(prNumber: number, headSha: string, title: string, message: string): Promise<MergeResult> {
    try {
      const result = await this.http.send<{ sha: string }>("PUT", `${this.repo}/pulls/${prNumber}/merge`, {
        sha: headSha,
        merge_method: "squash",
        commit_title: title,
        commit_message: message
      });
      return { status: "merged", sha: result.sha };
    } catch (error) {
      // 405: not mergeable, or a required check is still running. 409: the head moved.
      if (error instanceof HttpError && (error.status === 405 || error.status === 409)) {
        return { status: "blocked", message: error.message };
      }
      throw error;
    }
  }

  async closePullRequest(prNumber: number, comment: string): Promise<void> {
    await this.http.send("POST", `${this.repo}/issues/${prNumber}/comments`, { body: comment });
    await this.http.send("PATCH", `${this.repo}/pulls/${prNumber}`, { state: "closed" });
  }

  async deleteBranch(branch: string): Promise<void> {
    try {
      await this.http.send("DELETE", `${this.repo}/git/refs/heads/${branch}`);
    } catch (error) {
      // 404 and 422: the branch is already gone, for example because the repo deletes merged branches itself.
      if (!(error instanceof HttpError) || (error.status !== 404 && error.status !== 422)) throw error;
    }
  }
}
