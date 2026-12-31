// Reabre cada porta de propósito e exige que o verificador acuse. Rode com: node --test
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { WORKFLOWS, readWorkflows, validateAll } from "../scripts/validar-workflow.mjs";

const files = Object.keys(WORKFLOWS);
const node = (workflow, name) => workflow.nodes.find((item) => item.name === name);
const CHAT = "When chat message received";
const SERVER = "MCP Server Trigger";
const READER = "MCP Listar";
const WRITER = "MCP Alterar";
const APPROVAL = "Aprovação humana";

function withChange(targets, change) {
  const raws = readWorkflows();
  for (const file of targets) {
    const workflow = JSON.parse(raws[file]);
    change(workflow);
    raws[file] = JSON.stringify(workflow);
  }
  return raws;
}

test("os workflows do repositório passam", () => {
  assert.doesNotThrow(() => validateAll(readWorkflows()));
});

// [o que foi reaberto, mudança, erro esperado]
const openings = [
  ["chat público", (w) => (node(w, CHAT).parameters.public = true), /public: false/],
  ["chat público por expressão", (w) => (node(w, CHAT).parameters.public = "={{ true }}"), /public: false/],
  ["chat sem o campo public", (w) => delete node(w, CHAT).parameters.public, /public: false/],
  ["chat sem login", (w) => (node(w, CHAT).parameters.authentication = "none"), /fora do padrão fechado/],
  ["chat no n8n Chat", (w) => (node(w, CHAT).parameters.availableInChat = true), /fora do padrão fechado/],
  ["servidor sem senha", (w) => (node(w, SERVER).parameters.authentication = "none"), /MCP Server Trigger sem senha/],
  ["servidor sem o campo de senha", (w) => delete node(w, SERVER).parameters.authentication, /sem senha/],
  ["servidor sem credencial", (w) => delete node(w, SERVER).credentials, /credencial do MCP Server Trigger/],
  ["cliente sem senha", (w) => (node(w, READER).parameters.authentication = "none"), /MCP Listar: sem senha/],
  ["cliente fora da máquina", (w) => (node(w, READER).parameters.endpointUrl = "http://exemplo.com/mcp/agenda"), /endpoint/],
  ["webhook extra", (w) => w.nodes.push({ name: "Webhook", type: "n8n-nodes-base.webhook" }), /tipo desconhecido/],
  ["segundo chat", (w) => w.nodes.push({ ...node(w, CHAT), name: "Outro chat" }), /outra entrada: Outro chat/],
  ["segundo servidor MCP", (w) => w.nodes.push({ ...node(w, SERVER), name: "Outro MCP" }), /outra entrada: Outro MCP/],
  ["MCP da instância", (w) => (w.settings.availableInMCP = true), /settings/],
  ["workflow ativo", (w) => (w.active = true), /inativo/],
  ["agente apaga sem aprovação", (w) => node(w, READER).parameters.includeTools.push("delete_google_calendar_event"), /tools liberadas/],
  ["lista de tools vazia libera todas", (w) => (node(w, READER).parameters.includeTools = []), /tools liberadas/],
  ["todas as tools", (w) => (node(w, READER).parameters.include = "all"), /tools liberadas/],
  [
    "cliente de alterar ligado direto no agente",
    (w) => (w.connections[WRITER].ai_tool[0][0].node = "AI Agent"),
    /falta conexão MCP Alterar/,
  ],
  [
    "cliente de alterar ligado nos dois",
    (w) => w.connections[WRITER].ai_tool[0].push({ node: "AI Agent", type: "ai_tool", index: 0 }),
    /conexão inesperada MCP Alterar/,
  ],
  [
    "tool do calendário direto no agente",
    (w) => w.connections.delete_google_calendar_event.ai_tool[0].push({ node: "AI Agent", type: "ai_tool", index: 0 }),
    /conexão inesperada delete_google_calendar_event/,
  ],
  ["aprovação desativada", (w) => (node(w, APPROVAL).disabled = true), /nó desativado/],
  ["aprovação por texto livre", (w) => (node(w, APPROVAL).parameters.responseType = "freeText"), /esperar o botão/],
  ["aprovação sem os dados reais", (w) => (node(w, APPROVAL).parameters.message = "Posso?"), /dados reais/],
];

for (const file of files) {
  for (const [name, change, expected] of openings) {
    test(`acusa ${name} (${file})`, () => {
      assert.throws(() => validateAll(withChange([file], change)), expected);
    });
  }
}

// Montados em pedaços para o próprio teste não parecer um vazamento.
const secrets = {
  "chave do Google": "AI" + "za" + "x".repeat(35),
  "client secret do Google": "GOC" + "SPX-" + "abc123",
  "token do Google": "ya" + "29." + "abc123",
  "chave sk-": "s" + "k-proj-" + "a1".repeat(12),
  "saída do openssl rand -hex 32": "0a".repeat(32),
  "cabeçalho Bearer": "Bea" + "rer " + "abcdefgh12345678",
  "Gmail de verdade": "fulana" + "@gmail.com",
};
for (const [name, value] of Object.entries(secrets)) {
  test(`acusa segredo: ${name}`, () => {
    const raws = withChange(files, (w) => (node(w, "Nota — agente").parameters.content += ` ${value}`));
    assert.throws(() => validateAll(raws), /possível segredo/);
  });
}

test("acusa campo de senha preenchido, credencial real e dados de execução", () => {
  const change = (fn) => () => validateAll(withChange(files, fn));
  assert.throws(change((w) => (node(w, SERVER).parameters.token = "abc")), /possível segredo/);
  assert.throws(change((w) => (node(w, SERVER).credentials.httpBearerAuth.id = "k3Jd92")), /credencial real/);
  assert.throws(change((w) => (w.pinData = { [CHAT]: [{ json: {} }] })), /pinData/);
});

test("acusa quando os dois workflows divergem", () => {
  const diverge = (fn) => () => validateAll(withChange([files[1]], fn));
  assert.throws(
    diverge((w) => (node(w, "delete_google_calendar_event").parameters.toolDescription += " Pode apagar vários.")),
    /divergem em: delete_google_calendar_event/,
  );
  assert.throws(diverge((w) => (node(w, "AI Agent").parameters.options.systemMessage += " x")), /divergem em: AI Agent/);
  assert.throws(diverge((w) => (w.description = "x")), /divergem em: campos do workflow/);
});

test("docker-compose: portas só na máquina, chave obrigatória e imagem fixa", () => {
  const compose = readFileSync(new URL("../docker-compose.yml", import.meta.url), "utf8");
  const ports = [...compose.matchAll(/^\s+- "?([^"\s]*:\d+)"?\s*$/gm)].map((match) => match[1]);
  assert.deepEqual(ports, ["127.0.0.1:5678:5678", "127.0.0.1:11434:11434"]);
  assert.match(compose, /N8N_ENCRYPTION_KEY: \$\{N8N_ENCRYPTION_KEY:\?/);
  assert.match(compose, /N8N_DISABLE_PUBLIC_CHAT_TRIGGER: "true"/);
  assert.match(compose, /image: n8nio\/n8n:\d+\.\d+\.\d+$/m);
  const env = readFileSync(new URL("../.env.example", import.meta.url), "utf8");
  assert.match(env, /^N8N_ENCRYPTION_KEY=$/m, "o exemplo não pode trazer uma chave que funcione");
});
