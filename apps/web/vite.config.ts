import { DevToolsVite } from "@effect/ui-devtools/node";
import tailwindcss from "@tailwindcss/vite";
import { canonicalUrl, project, publicPages } from "@tx-agent-kit/config";
import { fileURLToPath, URL } from "node:url";
import { defineConfig, type PluginOption } from "vite";

function devToolsPlugin(): PluginOption {
  const rawPort = process.env.EFFECT_UI_DEVTOOLS_PORT;
  const parsedPort = rawPort ? Number(rawPort) : undefined;
  const port =
    parsedPort !== undefined && Number.isInteger(parsedPort) && parsedPort > 0
      ? parsedPort
      : undefined;
  const plugin = DevToolsVite.plugin({
    dispatch: true,
    ...(port !== undefined ? { port } : {}),
  });
  return {
    name: plugin.name,
    apply: (config, env) => plugin.apply(config, env),
    config: (config) => {
      const next = plugin.config({
        base: config.base,
        experimental: config.experimental,
      });
      return next
        ? {
            ...(next.base !== undefined ? { base: next.base } : {}),
            ...(next.experimental !== undefined
              ? {
                  experimental:
                    next.experimental.hmrPartialAccept !== undefined
                      ? { hmrPartialAccept: next.experimental.hmrPartialAccept }
                      : {},
                }
              : {}),
          }
        : undefined;
    },
    configResolved: (config) => {
      plugin.configResolved({
        base: config.base,
        experimental: config.experimental,
      });
    },
    resolveId: (id) => plugin.resolveId(id),
    load: (id) => plugin.load(id),
    transform(code, id, options) {
      return plugin.transform.call(this, code, id, options);
    },
    configureServer: (server) => {
      plugin.configureServer(server);
    },
    transformIndexHtml: async () => [...(await plugin.transformIndexHtml())],
  };
}

export default defineConfig(({ command }) => {
  const apiUrl =
    process.env.API_URL ??
    `http://127.0.0.1:${process.env.API_PORT ?? 4000}`;
  const plugins: PluginOption[] = [
    tailwindcss(),
    ...(command === "serve" ? [devToolsPlugin()] : []),
    {
      name: "public-development-metadata",
      apply: "serve",
      configureServer(server) {
        server.middlewares.use((request, response, next) => {
          const url = new URL(request.url ?? "/", "http://local");
          if (
            url.pathname === "/journal" ||
            url.pathname.startsWith("/journal/")
          ) {
            response.writeHead(308, {
              location:
                url.pathname.replace(/^\/journal/, "/blog") + url.search,
            });
            response.end();
            return;
          }
          next();
        });
      },
      transformIndexHtml(_html, ctx) {
        const path = (ctx.originalUrl ?? ctx.path).split("?")[0];
        const page = publicPages.find((item) => item.path === path);
        if (!page) {
          return [
            {
              tag: "meta",
              attrs: { name: "robots", content: "noindex,nofollow" },
              injectTo: "head",
            },
          ];
        }
        const title =
          path === "/" ? page.title : `${page.title} | ${project.name}`;
        const meta = (name: string, content: string, property = false) => ({
          tag: "meta",
          attrs: { [property ? "property" : "name"]: name, content },
          injectTo: "head" as const,
        });
        return {
          html: _html
            .replace(/<title>[^<]*<\/title>/, "")
            .replace(/<meta name="description"[^>]*>/, ""),
          tags: [
            { tag: "title", children: title, injectTo: "head" },
            {
              tag: "link",
              attrs: { rel: "canonical", href: canonicalUrl(path) },
              injectTo: "head",
            },
            meta("robots", "index,follow"),
            meta("description", page.description),
            meta("og:title", title, true),
            meta("og:description", page.description, true),
            meta("og:url", canonicalUrl(path), true),
            meta("og:type", "article" in page ? "article" : "website", true),
            meta("og:site_name", project.name, true),
            meta("og:image", canonicalUrl("/og-image.png"), true),
            meta("og:image:width", "1200", true),
            meta("og:image:height", "630", true),
            meta("twitter:card", "summary_large_image"),
            meta("twitter:title", title),
            meta("twitter:description", page.description),
            meta("twitter:image", canonicalUrl("/og-image.png")),
          ],
        };
      },
    },
  ];

  return {
    plugins,
    resolve: {
      alias: {
        "@": fileURLToPath(new URL("./src", import.meta.url)),
      },
    },
    server: {
      proxy: Object.fromEntries(
        [
          "/api",
          "/v1",
          "/mcp",
          "/.well-known",
          "/sitemap.xml",
          "/robots.txt",
          "/og-image.png",
        ].map((path) => [path, apiUrl]),
      ),
    },
    build: {
      outDir: "dist",
      rollupOptions: {
        output: {
          manualChunks(id) {
            if (id.includes("/node_modules/effect/dist/ui/")) {
              return "vendor-effect-ui";
            }
            if (id.includes("/node_modules/effect/")) {
              return "vendor-effect";
            }
            if (
              id.includes("/node_modules/better-auth/") ||
              id.includes("/node_modules/@better-auth/") ||
              id.includes("/node_modules/@better-fetch/")
            ) {
              return "vendor-auth";
            }
            if (
              id.includes("/packages/application/src/api") ||
              /\/packages\/application\/src\/(?:features\/[^/]+|platform)\/contract/.test(
                id,
              ) ||
              id.includes("/packages/domains/")
            ) {
              return "vendor-api";
            }
            return undefined;
          },
        },
      },
    },
  };
});
