import type { KubeErrorClass } from "./types";

// Ordered: the first matching rule wins. Azure token failures often also mention "Unauthorized" or "forbidden".
const RULES: { class: KubeErrorClass; test: RegExp; message: string }[] = [
  { class: "missingBinary", test: /is not recognized as an internal or external command|command not found/i, message: 'Program not found in PATH (for AKS clusters, install the Azure CLI "az").' },
  { class: "azureLogin", test: /az login|AADSTS|kubelogin|devicelogin|AzureCLICredential|refresh token|token (has )?expired|interactive (login|authentication)/i, message: 'Azure session expired or not logged in. Run "az login" in a terminal and retry.' },
  { class: "credentialsRejected", test: /Unauthorized|You must be logged in|provide credentials|getting credentials/i, message: "The cluster rejected the credentials. Log in again or check your kubeconfig." },
  { class: "forbidden", test: /forbidden|cannot (list|get|watch|patch|delete|create)/i, message: "Your user is not allowed to perform this operation on this cluster." },
  { class: "notfound", test: /NotFound|not found|doesn't have a resource type/i, message: "Resource not found." },
  { class: "timeout", test: /timed out|timeout/i, message: "The cluster did not answer in time." },
  { class: "unreachable", test: /Unable to connect|connection refused|no such host|i\/o timeout|dial tcp|context deadline exceeded|TLS handshake timeout|Bad Gateway|Service Unavailable|EOF$/im, message: "Could not reach the cluster. Is it running and reachable from this machine?" },
];

function firstLine(text: string): string {
  const line = text.split(/\r?\n/).find((l) => l.trim().length > 0) ?? "";
  return line.replace(/^error:\s*/i, "").slice(0, 300);
}

export function classifyKubeError(stderr: string): { class: KubeErrorClass; message: string; login: boolean } {
  const text = stderr.trim();
  for (const rule of RULES) {
    if (rule.test.test(text)) return { class: rule.class, message: rule.message, login: rule.class === "azureLogin" || rule.class === "credentialsRejected" };
  }
  return { class: "raw", message: firstLine(text) || "The command failed without a message.", login: false };
}
