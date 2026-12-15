import Foundation
import WebKit

/// Shared WKWebView browser automation engine (inspired by OpenMinis's BrowserUseOffload).
/// Exposed both as live MCP tools for Poke and as an interactive Browser tab in the UI.
@MainActor
final class BrowserController: NSObject, ObservableObject, WKNavigationDelegate {
    @Published var currentURL: String = "about:blank"
    @Published var pageTitle: String = "PokeClaw Browser"
    @Published var isLoading: Bool = false

    let webView: WKWebView
    private var loadContinuation: CheckedContinuation<Void, Never>?

    override init() {
        let config = WKWebViewConfiguration()
        config.allowsInlineMediaPlayback = true
        self.webView = WKWebView(frame: .zero, configuration: config)
        super.init()
        self.webView.navigationDelegate = self
    }

    func open(urlString: String) async -> String {
        let normalized = urlString.contains("://") ? urlString : "https://\(urlString)"
        guard let url = URL(string: normalized) else {
            return "Error: invalid URL \"\(urlString)\""
        }
        isLoading = true
        currentURL = url.absoluteString
        webView.load(URLRequest(url: url))

        await withCheckedContinuation { cont in
            self.loadContinuation = cont
            Task { @MainActor in
                try? await Task.sleep(nanoseconds: 10_000_000_000)
                if let pending = self.loadContinuation {
                    self.loadContinuation = nil
                    pending.resume()
                }
            }
        }
        isLoading = false
        currentURL = webView.url?.absoluteString ?? url.absoluteString
        pageTitle = webView.title ?? currentURL
        return "Loaded \(currentURL) — title: \"\(pageTitle)\""
    }

    func snapshotDOM(maxChars: Int = 6000) async -> String {
        let js = """
        (function() {
          const title = document.title || '';
          const url = location.href;
          const items = [];
          const els = document.querySelectorAll('a, button, input, textarea, select, [role="button"]');
          let idx = 1;
          for (const el of els) {
            if (idx > 45) break;
            const rect = el.getBoundingClientRect();
            if (rect.width <= 0 || rect.height <= 0) continue;
            const tag = el.tagName.toLowerCase();
            const isPassword = tag === 'input' && (el.type || '').toLowerCase() === 'password';
            const rawVal = isPassword ? (el.value ? '[password redacted]' : '') : (el.value || '');
            const text = (el.innerText || rawVal || el.getAttribute('aria-label') || el.placeholder || '').trim().slice(0, 60);
            const href = el.href ? ' -> ' + el.href.slice(0, 80) : '';
            items.push('[' + idx + '] <' + tag + '> ' + text + href);
            idx++;
          }
          const bodyText = (document.body ? document.body.innerText : '').replace(/\\s+/g, ' ').trim().slice(0, 2800);
          return 'URL: ' + url + '\\nTitle: ' + title + '\\n\\nInteractive Elements:\\n' + items.join('\\n') + '\\n\\nVisible Text:\\n' + bodyText;
        })();
        """
        do {
            let res = try await webView.evaluateJavaScript(js)
            let text = "\(res ?? "")"
            return text.count > maxChars ? String(text.prefix(maxChars)) + "\n…(truncated)" : text
        } catch {
            return "Error snapshotting DOM: \(error.localizedDescription)"
        }
    }

    func evalJS(_ script: String) async -> String {
        do {
            let res = try await webView.evaluateJavaScript(script)
            return res.map { "\($0)" } ?? "(undefined)"
        } catch {
            return "Error evaluating JS: \(error.localizedDescription)"
        }
    }

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        currentURL = webView.url?.absoluteString ?? currentURL
        pageTitle = webView.title ?? currentURL
        isLoading = false
        if let pending = loadContinuation {
            loadContinuation = nil
            pending.resume()
        }
    }

    func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) {
        isLoading = false
        if let pending = loadContinuation {
            loadContinuation = nil
            pending.resume()
        }
    }

    nonisolated func makeTools() -> [ToolDefinition] {
        [
            ToolDefinition(
                name: "ios_browser_open",
                category: .browser,
                description: "Open a webpage inside PokeClaw Mobile's built-in WKWebView browser.",
                permission: .write,
                inputSchema: [
                    "type": "object",
                    "required": ["url"],
                    "properties": [
                        "url": ["type": "string", "description": "URL to open."],
                    ],
                ],
                handler: { [weak self] args in
                    guard let self else { return .error("Browser unavailable") }
                    guard let url = args["url"] as? String, !url.isEmpty else {
                        return .error("url is required.")
                    }
                    let out = await self.open(urlString: url)
                    return out.hasPrefix("Error:") ? .error(out) : .ok(out)
                }
            ),
            ToolDefinition(
                name: "ios_browser_snapshot",
                category: .browser,
                description: "Read the current webpage URL, title, interactive elements (links/buttons/inputs), and visible text from the built-in browser.",
                permission: .read,
                inputSchema: ["type": "object", "properties": [String: Any]()],
                handler: { [weak self] _ in
                    guard let self else { return .error("Browser unavailable") }
                    let out = await self.snapshotDOM()
                    return out.hasPrefix("Error") ? .error(out) : .ok(out)
                }
            ),
            ToolDefinition(
                name: "ios_browser_eval",
                category: .browser,
                description: "Run JavaScript inside the built-in WKWebView browser to click buttons, fill forms, scroll, or extract structured data.",
                permission: .write,
                inputSchema: [
                    "type": "object",
                    "required": ["script"],
                    "properties": [
                        "script": ["type": "string", "description": "JavaScript expression or IIFE to evaluate."],
                    ],
                ],
                handler: { [weak self] args in
                    guard let self else { return .error("Browser unavailable") }
                    guard let script = args["script"] as? String, !script.isEmpty else {
                        return .error("script is required.")
                    }
                    let out = await self.evalJS(script)
                    return out.hasPrefix("Error") ? .error(out) : .ok(out)
                }
            ),
        ]
    }
}
