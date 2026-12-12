import assert from "node:assert/strict";
import test from "node:test";
import { buildMessagesRequest, parseMessagesResponse } from "../src/writingApi.ts";

test("writing API builds an Anthropic Messages request against the user's own base URL", () => {
  const request = buildMessagesRequest({ baseUrl: "https://www.zeoapi.com/", model: "claude-opus-4.6-high", apiKey: "k", prompt: "写一段" });
  assert.equal(request.url, "https://www.zeoapi.com/v1/messages");
  assert.equal(request.headers["x-api-key"], "k");
  assert.equal(request.headers.Authorization, "Bearer k");
  assert.equal(request.headers["anthropic-version"], "2023-06-01");
  const body = JSON.parse(request.body);
  assert.equal(body.model, "claude-opus-4.6-high");
  assert.deepEqual(body.messages, [{ role: "user", content: "写一段" }]);
  assert.ok(body.max_tokens >= 16000);
  assert.equal(buildMessagesRequest({ baseUrl: "https://x.com/v1", model: "m", apiKey: "k", prompt: "p" }).url, "https://x.com/v1/messages");
  assert.throws(() => buildMessagesRequest({ baseUrl: "", model: "m", apiKey: "k", prompt: "p" }), /Base URL/);
  assert.throws(() => buildMessagesRequest({ baseUrl: "http://x.com", model: "m", apiKey: "k", prompt: "p" }), /https/);
  assert.throws(() => buildMessagesRequest({ baseUrl: "https://x.com", model: "m", apiKey: "", prompt: "p" }), /Key/);
});

test("writing API reads text blocks, reports upstream errors plainly and flags truncation", () => {
  assert.equal(parseMessagesResponse(200, { content: [{ type: "thinking", thinking: "…" }, { type: "text", text: "第一段" }, { type: "text", text: "第二段" }], stop_reason: "end_turn" }), "第一段第二段");
  assert.throws(() => parseMessagesResponse(401, { error: { message: "invalid api key" } }), /401.*invalid api key/);
  assert.throws(() => parseMessagesResponse(200, { content: [] }), /没有返回/);
  assert.throws(() => parseMessagesResponse(200, { content: [{ type: "text", text: "半截" }], stop_reason: "max_tokens" }), /被截断/);
});
