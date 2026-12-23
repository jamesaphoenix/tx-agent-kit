/// <reference types="vite/client" />
import "effect/ui/html/HtmlHead";
import "./style.css";
import { Effect, Layer } from "effect";
import { Router } from "effect/ui";
import { BrowserHost, BrowserRouter } from "effect/ui/html";
import { App } from "@/app/app";
import { StripeServiceLive } from "@/features/billing/stripe-mount";
import { AuthClientLive } from "@/lib/auth-client";
import { EdgeClientLive } from "@/lib/edge-client";
import { initializeWebSentry } from "@/lib/sentry";
import { AppServicesLayer } from "@/app/layers";
import { AppRoute } from "@/lib/routes";
import { loadWebSettings } from "@/lib/web-settings";

const rootElement = document.getElementById("root");

if (rootElement) {
  void loadWebSettings();
  void initializeWebSentry();
  const ServicesLive = AppServicesLayer.pipe(
    Layer.provide(EdgeClientLive),
    Layer.provide(AuthClientLive),
    Layer.provideMerge(StripeServiceLive),
  );

  // Dev-only inspector overlay + browser WebMCP registration (tree-shaken from prod builds).
  const DevToolsLive = import.meta.env.DEV
    ? Layer.unwrap(
        Effect.promise(() => import("@effect/ui-devtools")).pipe(
          Effect.map(({ DevTools }) =>
            DevTools.layer({
              position: "BottomRight",
              webMcp: { dispatch: true },
            }),
          ),
        ),
      )
    : Layer.empty;

  const AppLayer = BrowserHost.mount(
    App,
    Router.props(AppRoute),
    rootElement,
  ).pipe(
    Layer.provide(DevToolsLive),
    Layer.provide(BrowserRouter.layer({ routes: AppRoute })),
    Layer.provide(ServicesLive),
  );

  Effect.runFork(Layer.launch(AppLayer));
}
