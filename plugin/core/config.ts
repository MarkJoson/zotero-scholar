// Pure protocol and endpoint configuration. Preferences, credentials and
// network access are passed in by adapters; this module never touches a host.
export type Role = "chat" | "translate" | "full" | "oc"

export const CONFIG_PREF = "extensions.zotero.scholar.config"
export const DEFAULT_CONCURRENCY = 16
export const USAGE_LIMIT_MAX = 1_000_000_000
export const CONCURRENCY_LEVELS: readonly number[] = Array.from(
  {length: DEFAULT_CONCURRENCY}, (_, index) => index + 1
)
export const EFFORTS: readonly string[] = ["default", "low", "medium", "high"]
export const TIMEOUTS: readonly number[] = [60, 180, 300, 600, 900]

export interface ProtocolDefinition {
  readonly label: string
  readonly npm: string
  readonly path: string
}
export const protocols: ReadonlyMap<string, ProtocolDefinition> = new Map<string, ProtocolDefinition>([
  ["chat", {label: "OpenAI Chat Completions", npm: "@ai-sdk/openai-compatible", path: "/chat/completions"}],
  ["responses", {label: "OpenAI Responses", npm: "@ai-sdk/openai", path: "/responses"}],
  ["anthropic", {label: "Anthropic Messages", npm: "@ai-sdk/anthropic", path: "/messages"}]
])

export interface RoleDefinition {
  readonly role: Role
  readonly title: string
  readonly symbol: string
  readonly urlField?: string
  readonly modelField?: string
  readonly keyField?: string
}
export const roles: readonly RoleDefinition[] = [
  {role: "chat", title: "对话", symbol: "chat", urlField: "baseURL", modelField: "model", keyField: "apiKey"},
  {role: "translate", title: "划词快译", symbol: "translate", urlField: "translateURL",
    modelField: "translateModel", keyField: "translateKey"},
  {role: "full", title: "全文翻译", symbol: "page", urlField: "fullURL",
    modelField: "fullModel", keyField: "fullKey"},
  {role: "oc", title: "OpenCode", symbol: "agent"}
]

export function loopback(address: URL): boolean {
  return ["127.0.0.1", "[::1]", "localhost"].includes(address.hostname)
}

export function endpoint(value: string, local = false): string {
  const address = new URL(value)
  const loop = loopback(address)
  if (address.username || address.password || address.search || address.hash ||
      (local && !loop) || !(address.protocol === "https:" || (loop && address.protocol === "http:"))) {
    throw new Error(local
      ? "OpenCode 仅允许本机回环地址"
      : "请使用 HTTPS 或本机 HTTP 地址，勿在地址中包含凭据或参数")
  }
  return address.href.replace(/\/+$/, "")
}

// Protocol belongs to this endpoint's managed OpenCode provider. Direct
// requests, including translation, retain their independent chat transport.
export function ocProvider(url: string, protocol = "chat"): ProtocolDefinition & {baseURL: string} {
  const provider = protocols.get(protocol)
  if (!provider) throw Error("请选择 OpenCode 接口协议。")
  let baseURL = endpoint(url)
  if (protocol === "anthropic" && new URL(baseURL).pathname === "/") baseURL += "/v1"
  return {...provider, baseURL}
}

export function readLocalOnly(preferences: string): boolean {
  return JSON.parse(preferences).localOnly === true
}

export function checkAccess(url: string, localOnly: boolean, required = false): void {
  if (!required && !localOnly) return
  let address: URL | undefined
  try { address = new URL(url) } catch { address = undefined }
  if (!address || !loopback(address) || !["http:", "https:"].includes(address.protocol) ||
      address.username || address.password) {
    throw Error("已开启仅本机访问，请使用本机模型接入点或本地缓存。")
  }
}

export interface ConfigEndpoint {
  id: string
  name: string
  url: string
  models: string[]
  keyUsed?: boolean
  ocProtocol?: string
}
export interface Route {
  endpoint: string
  model: string
}
export interface OpenCodeOptions {
  effort: string
  timeout: number
  auto: boolean
  background: boolean
  instructions: string
}
export interface ConfigState {
  version: 3
  endpoints: ConfigEndpoint[]
  routes: Record<Role, Route>
  openCode: OpenCodeOptions
  translationConcurrency: number
  translationConcurrencyDefault: number
  localOnly: boolean
  maxTranslationRequests: number
  maxTranslationChars: number
}

export function readPreferences(preferences: string): ConfigState {
  const cfg = JSON.parse(preferences) as Record<string, any>
  const endpoints: ConfigEndpoint[] = []
  const routes: Partial<Record<Role, Route>> = {}
  // Retire service endpoints without turning a local service password into
  // an API key, or rebinding any session to an unrelated provider.
  if (cfg.version === 2 || cfg.version === 3) {
    for (const ep of cfg.endpoints) {
      if (ep.oc) continue
      const {id, name, url, models, keyUsed} = ep
      endpoints.push({
        id, name, url, models: models || [], keyUsed,
        ocProtocol: protocols.has(ep.ocProtocol) ? ep.ocProtocol : "chat"
      })
    }
    for (const {role} of roles) {
      const route = cfg.routes[role]
      if (route && endpoints.some(ep => ep.id === route.endpoint)) {
        routes[role] = {endpoint: route.endpoint, model: route.model || ""}
      }
    }
  } else {
    for (const {role, title, urlField, modelField} of roles) {
      if (!urlField || !modelField) continue
      if (!cfg[urlField]) continue
      endpoints.push({
        id: role, name: role === "chat" ? "对话服务" : title,
        url: cfg[urlField], models: []
      })
      routes[role] = {endpoint: role, model: cfg[modelField] || ""}
    }
  }
  if (!endpoints.length) {
    endpoints.push({id: "chat", name: "对话服务", url: "", models: []})
    routes.chat = {endpoint: "chat", model: ""}
  }
  for (const {role} of roles) routes[role] ??= {endpoint: "", model: ""}
  const oc = cfg.openCode || {}
  const openCode: OpenCodeOptions = {
    effort: ["low", "medium", "high"].includes(oc.effort) ? oc.effort : "default",
    timeout: TIMEOUTS.includes(oc.timeout) ? oc.timeout : 180,
    auto: oc.auto !== false,
    background: oc.background !== false,
    instructions: typeof oc.instructions === "string" ? oc.instructions.slice(0, 4000) : ""
  }
  // Old settings saved 4 even if the concurrency control was never touched.
  const oldDefault = cfg.translationConcurrencyDefault === undefined &&
    cfg.translationConcurrency === 4
  const translationConcurrency = !oldDefault && CONCURRENCY_LEVELS.includes(cfg.translationConcurrency)
    ? cfg.translationConcurrency : DEFAULT_CONCURRENCY
  const localOnly = cfg.localOnly === true
  const usageLimit = (value: unknown): number =>
    typeof value === "number" && Number.isInteger(value) &&
      value >= 0 && value <= USAGE_LIMIT_MAX ? value : 0
  return {
    version: 3, endpoints, routes: routes as Record<Role, Route>, openCode,
    translationConcurrency, translationConcurrencyDefault: DEFAULT_CONCURRENCY, localOnly,
    maxTranslationRequests: usageLimit(cfg.maxTranslationRequests),
    maxTranslationChars: usageLimit(cfg.maxTranslationChars)
  }
}

export interface ManagedConfig {
  options: OpenCodeOptions
  id: string
  url: string
  protocol: string
  model: string
  apiKey: string
  missingKey: boolean
}
export interface ResolvedConfig {
  openCode: OpenCodeOptions
  translationConcurrency: number
  localOnly: boolean
  maxTranslationRequests: number
  maxTranslationChars: number
  managed?: ManagedConfig
  [field: string]: unknown
}
export interface CredentialSet {
  readonly values: ReadonlyMap<string, string>
}
export type CredentialReader = (endpoints: readonly ConfigEndpoint[]) => CredentialSet

export function config(preferences: string, readCredentials: CredentialReader): ResolvedConfig {
  const state = readPreferences(preferences)
  const resolved: ResolvedConfig = {
    openCode: state.openCode,
    translationConcurrency: state.translationConcurrency,
    localOnly: state.localOnly,
    maxTranslationRequests: state.maxTranslationRequests,
    maxTranslationChars: state.maxTranslationChars
  }
  const {values} = readCredentials(state.endpoints)
  for (const {role, urlField, modelField, keyField} of roles) {
    const route = state.routes[role]
    const ep = state.endpoints.find(endpoint => endpoint.id === route.endpoint)
    const secret = (ep && values.get(ep.id)) || ""
    if (role === "oc") {
      if (!ep || !ep.url || !route.model) continue
      resolved.managed = {
        options: state.openCode, id: ep.id, url: ep.url,
        protocol: ep.ocProtocol || "chat", model: route.model,
        apiKey: secret, missingKey: !!ep.keyUsed && !secret
      }
      continue
    }
    if (!urlField || !modelField || !keyField) continue
    resolved[role + "EndpointId"] = ep?.id
    resolved[urlField] = ep?.url || ""
    resolved[modelField] = ep ? route.model : ""
    resolved[keyField] = secret
    if (ep?.keyUsed && !secret) resolved[role + "MissingKey"] = true
  }
  return resolved
}

export interface ModelResponse {
  readonly ok: boolean
  readonly status: number
  readonly headers: {get(name: string): string | null}
  json(): Promise<unknown>
}
export interface NetworkAdapter {
  fetch(url: string, init: {
    headers: Record<string, string>
    signal?: AbortSignal
    redirect: "error"
    credentials: "omit"
  }): Promise<ModelResponse>
}
export interface IndexModelsRequest {
  network: NetworkAdapter
  endpoint: {url: string; ocProtocol?: string}
  apiKey?: string
  signal?: AbortSignal
  localOnly?: boolean
  required?: boolean
}

export async function indexModels(request: IndexModelsRequest): Promise<string[]> {
  const {network, endpoint: target, apiKey = "", signal, localOnly = false, required = false} = request
  const {baseURL} = ocProvider(target.url, target.ocProtocol)
  checkAccess(baseURL, localOnly, required)
  const headers: Record<string, string> = {Accept: "application/json"}
  if (target.ocProtocol === "anthropic") {
    headers["anthropic-version"] = "2023-06-01"
    if (apiKey) headers["x-api-key"] = apiKey
  } else if (apiKey) {
    headers.Authorization = "Bearer " + apiKey
  }
  const response = await network.fetch(baseURL + "/models", {
    headers, signal, redirect: "error", credentials: "omit"
  })
  if (!response.ok) throw new Error("HTTP " + response.status)
  if (!response.headers.get("content-type")?.includes("json"))
    throw new Error("服务没有提供模型列表")
  const payload = await response.json() as unknown
  const data = payload && typeof payload === "object" && "data" in payload
    ? (payload as {data?: unknown}).data || payload
    : payload
  if (!Array.isArray(data)) throw new Error("服务没有提供模型列表")
  const raw = data.map(item => typeof item === "string" ? item :
    item && typeof item === "object" ? (item as {id?: unknown}).id : undefined)
  const ids = [...new Set(raw.filter((id): id is string =>
    typeof id === "string" && id.trim() !== "" && id.length < 512))].sort()
  if (!ids.length) throw new Error("列表为空")
  return ids
}
