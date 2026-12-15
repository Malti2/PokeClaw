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
            VStack(spacing: 0) {
                HStack(spacing: 8) {
                    TextField("Enter URL…", text: $urlInput)
                        .textInputAutocapitalization(.never)
                        .autocorrectionDisabled()
                        .keyboardType(.URL)
                        .padding(.horizontal, 10)
                        .padding(.vertical, 7)
                        .background(Color(.secondarySystemBackground))
                        .clipShape(RoundedRectangle(cornerRadius: 10))
                        .onSubmit {
                            Task { _ = await browser.open(urlString: urlInput) }
                        }

                    Button {
                        Task { _ = await browser.open(urlString: urlInput) }
                    } label: {
                        Image(systemName: browser.isLoading ? "hourglass" : "arrow.right.circle.fill")
                            .font(.title3)
                    }
                }
                .padding(.horizontal, 12)
                .padding(.vertical, 8)

                Divider()
                WebViewRepresentable(webView: browser.webView)
                    .ignoresSafeArea(edges: .bottom)
            }
            .navigationTitle("Agent Browser")
            .navigationBarTitleDisplayMode(.inline)
            .onChange(of: browser.currentURL) { _, newURL in
                if newURL != "about:blank" {
                    urlInput = newURL
                }
            }
        }
    }
}
