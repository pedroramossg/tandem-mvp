declare global {
  var __tandemOtelStarted: boolean | undefined;
}

export async function register(): Promise<void> {
  if (process.env.NEXT_RUNTIME !== "nodejs") {
    return;
  }

  const otlpEndpoint = process.env.OTEL_EXPORTER_OTLP_ENDPOINT?.trim();
  if (!otlpEndpoint) {
    return;
  }

  if (globalThis.__tandemOtelStarted) {
    return;
  }
  globalThis.__tandemOtelStarted = true;

  const [{ NodeSDK }, { getNodeAutoInstrumentations }] = await Promise.all([
    import(/* webpackIgnore: true */ "@opentelemetry/sdk-node"),
    import(/* webpackIgnore: true */ "@opentelemetry/auto-instrumentations-node"),
  ]);

  const sdk = new NodeSDK({
    serviceName: process.env.OTEL_SERVICE_NAME ?? "tandem-web",
    instrumentations: [
      getNodeAutoInstrumentations({
        "@opentelemetry/instrumentation-fs": { enabled: false },
      }),
    ],
  });

  sdk.start();
}

