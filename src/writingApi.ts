// 写作 API：用户自己的 Claude 兼容中转（如 zeoAPI），按 Anthropic Messages 协议发一次请求，无工具、无会话。
// 只有作者在右上角明确选了「API」才会调用；失败直接报错，不换别的 AI。

export const WRITING_API_MAX_TOKENS = 32_000;

export function buildMessagesRequest(input: { baseUrl: string; model: string; apiKey: string; prompt: string }): { url: string; headers: Record<string, string>; body: string } {
  const base = input.baseUrl.trim().replace(/\/+$/, "");
  if (!base) throw new Error("请先在设置里填写写作 API 的 Base URL。");
  if (!/^https:\/\//i.test(base)) throw new Error("写作 API 的 Base URL 必须是 https 地址。");
  if (!input.apiKey.trim()) throw new Error("请先在设置里保存写作 API Key。");
  if (!input.model.trim()) throw new Error("请先在设置里填写写作 API 的模型名。");
  return {
    url: `${base.replace(/\/v1$/i, "")}/v1/messages`,
    // 中转站有的认 x-api-key，有的认 Bearer；两个都带，只发往作者自己填的地址。
    headers: { "Content-Type": "application/json", "x-api-key": input.apiKey.trim(), Authorization: `Bearer ${input.apiKey.trim()}`, "anthropic-version": "2023-06-01" },
    body: JSON.stringify({ model: input.model.trim(), max_tokens: WRITING_API_MAX_TOKENS, messages: [{ role: "user", content: input.prompt }] }),
  };
}

export function parseMessagesResponse(status: number, json: unknown): string {
  const value = json && typeof json === "object" ? json as Record<string, unknown> : {};
  if (status < 200 || status >= 300) {
    const error = value.error && typeof value.error === "object" ? (value.error as Record<string, unknown>).message : value.message;
    throw new Error(`写作 API 返回 ${status}：${typeof error === "string" ? error.slice(0, 200) : "请求失败"}`);
  }
  const blocks = Array.isArray(value.content) ? value.content : [];
  const text = blocks.map(block => block && typeof block === "object" && (block as Record<string, unknown>).type === "text" ? String((block as Record<string, unknown>).text ?? "") : "").join("");
  if (!text.trim()) throw new Error("写作 API 没有返回文字，请检查模型名或稍后重试。");
  if (value.stop_reason === "max_tokens") throw new Error("写作 API 的输出被截断了（超过输出上限），请精简要求后重试。");
  return text;
}
