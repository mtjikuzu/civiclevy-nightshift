export const SONAR_HOST = "https://sonarcloud.io";
export const CIVICLEVY_SONAR_PROJECT_KEY = "mtjikuzu_civiclevy";

export type FetchJson = (url: string) => Promise<unknown>;

/** Builds a JSON GET helper from the global fetch; tests inject their own FetchJson. */
export function createFetchJson(fetchImpl: typeof fetch = globalThis.fetch): FetchJson {
  return async (url: string): Promise<unknown> => {
    const response = await fetchImpl(url, { headers: { Accept: "application/json" } });
    if (!response.ok) {
      throw new Error(`GET ${url} failed with status ${response.status}`);
    }
    return (await response.json()) as unknown;
  };
}

export function qualityGateUrl(prNumber: number): string {
  return `${SONAR_HOST}/api/qualitygates/project_status?projectKey=${CIVICLEVY_SONAR_PROJECT_KEY}&pullRequest=${prNumber}`;
}

export function openIssuesUrl(): string {
  return `${SONAR_HOST}/api/issues/search?componentKeys=${CIVICLEVY_SONAR_PROJECT_KEY}&resolved=false`;
}

export function pullRequestIssuesUrl(prNumber: number): string {
  return `${openIssuesUrl()}&pullRequest=${prNumber}`;
}

export interface SonarGateCondition {
  metricKey: string;
  status: string;
  actualValue: string | null;
  comparator: string | null;
  errorThreshold: string | null;
}

export function parseQualityGateDetails(payload: unknown): { status: string | null; conditions: SonarGateCondition[] } {
  const root = payload !== null && typeof payload === "object" ? (payload as Record<string, unknown>) : {};
  const projectStatus = root.projectStatus;
  if (projectStatus === null || typeof projectStatus !== "object") return { status: null, conditions: [] };
  const entry = projectStatus as Record<string, unknown>;
  const status = typeof entry.status === "string" ? entry.status : null;
  const rawConditions = Array.isArray(entry.conditions) ? entry.conditions : [];
  const conditions: SonarGateCondition[] = [];
  for (const raw of rawConditions) {
    if (raw === null || typeof raw !== "object") continue;
    const item = raw as Record<string, unknown>;
    const text = (key: string): string | null => {
      const value = item[key];
      if (typeof value === "string") return value;
      if (typeof value === "number") return String(value);
      return null;
    };
    conditions.push({
      metricKey: text("metricKey") ?? "",
      status: text("status") ?? "UNKNOWN",
      actualValue: text("actualValue"),
      comparator: text("comparator"),
      errorThreshold: text("errorThreshold")
    });
  }
  return { status, conditions };
}

export function parseQualityGateStatus(payload: unknown): string | null {
  const root = payload !== null && typeof payload === "object" ? (payload as Record<string, unknown>) : {};
  const status = root.projectStatus;
  if (status !== null && typeof status === "object") {
    const value = (status as Record<string, unknown>).status;
    if (typeof value === "string") return value;
  }
  return null;
}

export interface SonarIssue {
  key: string;
  message: string;
  severity: string;
}

export interface SonarIssuesResult {
  available: boolean;
  count: number;
  issues: SonarIssue[];
  error?: string;
}

export function parseOpenIssues(payload: unknown): { count: number; issues: SonarIssue[] } {
  const root = payload !== null && typeof payload === "object" ? (payload as Record<string, unknown>) : {};
  const total = typeof root.total === "number" ? root.total : 0;
  const rawIssues = Array.isArray(root.issues) ? root.issues : [];
  const issues: SonarIssue[] = [];
  for (const raw of rawIssues) {
    if (issues.length >= 20) break;
    if (raw === null || typeof raw !== "object") continue;
    const entry = raw as Record<string, unknown>;
    issues.push({
      key: typeof entry.key === "string" ? entry.key : "",
      message: typeof entry.message === "string" ? entry.message : "",
      severity: typeof entry.severity === "string" ? entry.severity : "UNKNOWN"
    });
  }
  return { count: total, issues };
}

export interface SonarService {
  qualityGate(prNumber: number): Promise<string | null>;
  openIssues(): Promise<SonarIssuesResult>;
  qualityGateDetails?(prNumber: number): Promise<{ status: string | null; conditions: SonarGateCondition[] }>;
  pullRequestIssues?(prNumber: number): Promise<SonarIssuesResult>;
}

export function createSonarService(options: { fetchJson?: FetchJson; projectKey?: string } = {}): SonarService {
  const fetchJson = options.fetchJson ?? createFetchJson();
  const projectKey = options.projectKey ?? CIVICLEVY_SONAR_PROJECT_KEY;
  const fetchIssues = async (url: string): Promise<SonarIssuesResult> => {
    try {
      const parsed = parseOpenIssues(await fetchJson(url));
      return { available: true, count: parsed.count, issues: parsed.issues };
    } catch (error) {
      return {
        available: false,
        count: 0,
        issues: [],
        error: error instanceof Error ? error.message : String(error)
      };
    }
  };
  return {
    async qualityGate(prNumber: number): Promise<string | null> {
      try {
        const url = `${SONAR_HOST}/api/qualitygates/project_status?projectKey=${projectKey}&pullRequest=${prNumber}`;
        return parseQualityGateStatus(await fetchJson(url));
      } catch {
        return null;
      }
    },
    async qualityGateDetails(prNumber: number): Promise<{ status: string | null; conditions: SonarGateCondition[] }> {
      try {
        const url = `${SONAR_HOST}/api/qualitygates/project_status?projectKey=${projectKey}&pullRequest=${prNumber}`;
        return parseQualityGateDetails(await fetchJson(url));
      } catch {
        return { status: null, conditions: [] };
      }
    },
    async openIssues(): Promise<SonarIssuesResult> {
      return fetchIssues(`${SONAR_HOST}/api/issues/search?componentKeys=${projectKey}&resolved=false`);
    },
    async pullRequestIssues(prNumber: number): Promise<SonarIssuesResult> {
      return fetchIssues(`${SONAR_HOST}/api/issues/search?componentKeys=${projectKey}&resolved=false&pullRequest=${prNumber}`);
    }
  };
}
