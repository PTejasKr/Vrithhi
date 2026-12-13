/**
 * Safe DOM helpers & Chrome runtime wrappers (avoids innerHTML completely).
 */

export function el(tag, attrs = {}, children = []) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v === null || v === undefined) continue;
    if (k === "class") node.className = v;
    else if (k === "text") node.textContent = String(v);
    else if (k.startsWith("on") && typeof v === "function") {
      node.addEventListener(k.slice(2).toLowerCase(), v);
    } else if (k === "checked") {
      node.checked = Boolean(v);
    } else if (k === "disabled") {
      node.disabled = Boolean(v);
    } else if (k === "value") {
      node.value = String(v);
    } else {
      node.setAttribute(k, String(v));
    }
  }
  const childArr = Array.isArray(children) ? children : [children];
  for (const child of childArr) {
    if (child === null || child === undefined || child === false) continue;
    node.appendChild(typeof child === "string" || typeof child === "number"
      ? document.createTextNode(String(child))
      : child);
  }
  return node;
}

export function clearAndAppend(container, nodes) {
  container.replaceChildren(...(Array.isArray(nodes) ? nodes : [nodes]));
}

export async function sendBg(type, payload = {}) {
  const res = await chrome.runtime.sendMessage({ type, payload });
  if (!res || !res.ok) {
    throw new Error(res?.error || "Extension background communication failed.");
  }
  return res.data;
}

export function scoreBadgeClass(score) {
  if (score >= 75) return "badge-green";
  if (score >= 50) return "badge-amber";
  return "badge-red";
}

export function verificationBadgeClass(status) {
  if (status === "VERIFIED") return "badge-green";
  if (status === "UNVERIFIED") return "badge-amber";
  return "badge-neutral";
}

export function triggerFileDownload(filename, blob) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 4000);
}

export function base64ToUint8(base64) {
  const bin = atob(base64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return bytes;
}
