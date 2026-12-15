import SwiftUI
import WebKit

private struct WebViewRepresentable: UIViewRepresentable {
    let webView: WKWebView

    func makeUIView(context: Context) -> WKWebView { webView }
    func updateUIView(_ uiView: WKWebView, context: Context) {}
}

struct BrowserView: View {
    @ObservedObject var browser: BrowserController
    @State private var urlInput = "https://poke.com"

    var body: some View {
        NavigationStack {
            WebViewRepresentable(webView: browser.webView)
                .ignoresSafeArea(edges: .bottom)
                .safeAreaInset(edge: .top) {
                    GlassGroup(spacing: 8) {
                        HStack(spacing: 8) {
                            Button {
                                browser.webView.goBack()
                            } label: {
                                Image(systemName: "chevron.left")
                                    .font(.system(size: 14, weight: .semibold))
                                    .frame(width: 34, height: 34)
                                    .glassCircle(interactive: true)
                            }
                            .buttonStyle(.plain)

                            TextField("Enter URL…", text: $urlInput)
                                .textInputAutocapitalization(.never)
                                .autocorrectionDisabled()
                                .keyboardType(.URL)
                                .font(.subheadline)
                                .padding(.horizontal, 14)
                                .padding(.vertical, 8)
                                .glassPill()
                                .onSubmit {
                                    Task { _ = await browser.open(urlString: urlInput) }
                                }

                            Button {
                                Task { _ = await browser.open(urlString: urlInput) }
                            } label: {
                                Image(systemName: browser.isLoading ? "hourglass" : "arrow.right")
                                    .font(.system(size: 14, weight: .semibold))
                                    .foregroundStyle(.white)
                                    .frame(width: 34, height: 34)
                                    .glassCircle(interactive: true, tint: Color.accentColor)
                            }
                            .buttonStyle(.plain)
                        }
                        .padding(.horizontal, 12)
                        .padding(.vertical, 8)
                    }
                }
                .navigationTitle("Browser")
                .navigationBarTitleDisplayMode(.inline)
                .onChange(of: browser.currentURL) { _, newURL in
                    if newURL != "about:blank" {
                        urlInput = newURL
                    }
                }
        }
    }
}
