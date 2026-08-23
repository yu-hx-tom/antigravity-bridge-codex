export function redactSensitive(value) {
  return String(value ?? "")
    .replace(/((?:authorization|proxy-authorization)\s*[:=]\s*(?:bearer|basic)\s+)[^\s,;"']+/gi, "$1[redacted]")
    .replace(/((?:cookie|set-cookie)\s*:\s*)[^\r\n]+/gi, "$1[redacted]")
    .replace(/((?:x-api-key|api-key|apikey)\s*[:=]\s*)[^\s,;"']+/gi, "$1[redacted]")
    .replace(/("(?:access[_-]?token|refresh[_-]?token|id[_-]?token|token|password|passwd|username|uuid|private[_-]?key|client[_-]?secret|code[_-]?verifier|proxy[_-]?url|secret)"\s*:\s*")[^"]*/gi, "$1[redacted]")
    .replace(/('(?:access[_-]?token|refresh[_-]?token|id[_-]?token|token|password|passwd|username|uuid|private[_-]?key|client[_-]?secret|code[_-]?verifier|proxy[_-]?url|secret)'\s*:\s*')[^']*/gi, "$1[redacted]")
    .replace(/\b((?:access|refresh|id)[_-]?token|token|password|passwd|username|uuid|private[_-]?key|client[_-]?secret|code[_-]?verifier|secret)\s*[:=]\s*([^\s,;]+)/gi, "$1=[redacted]")
    .replace(/([?&#](?:access_token|refresh_token|id_token|token|code|state|password|client_secret|code_verifier|api_key|key|secret)=)[^&#\s]+/gi, "$1[redacted]")
    .replace(/\b(?:ss|trojan|vmess|vless|anytls|tuic|hysteria2|socks5h?):\/\/[^\s"']+/gi, "[redacted-proxy-uri]")
    .replace(/((?:https?):\/\/)([^@\s/:]+):([^@\s]+)@/gi, "$1[redacted]:[redacted]@")
    .replace(/\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g, "[redacted-jwt]")
    .replace(/\bag(?:c|m|ui)_[A-Za-z0-9_-]+\b/g, "[redacted-key]")
    .replace(/\b[A-Z]:\\Users\\[^\\\s]+/gi, "%USERPROFILE%")
    .replace(/\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/gi, "[redacted-email]");
}
