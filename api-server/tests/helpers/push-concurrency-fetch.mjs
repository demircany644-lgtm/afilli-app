globalThis.fetch = async (input) => {
  const url = typeof input === 'string' || input instanceof URL ? String(input) : input?.url;
  if (url !== 'https://exp.host/--/api/v2/push/send') {
    throw new Error(`Unexpected outbound request in concurrent push test: ${url ?? 'unknown URL'}`);
  }

  process.stdout.write('PUSH_CONCURRENCY_TEST_EXPO_REQUEST_STARTED\n');
  await new Promise((resolve) => setTimeout(resolve, 2500));
  process.stdout.write('PUSH_CONCURRENCY_TEST_EXPO_REQUEST_SUCCEEDED\n');
  return new Response(JSON.stringify({ data: { status: 'ok' } }), {
    status: 200,
    headers: { 'content-type': 'application/json' },
  });
};
