const mode = process.env.AFFILLI_PUSH_SHUTDOWN_FETCH_MODE;
let failOnceRequestCount = 0;

if (mode) {
  globalThis.fetch = async (input) => {
    const url = typeof input === 'string' || input instanceof URL ? String(input) : input?.url;
    if (url !== 'https://exp.host/--/api/v2/push/send') {
      throw new Error(`Unexpected outbound request in isolated push-shutdown test: ${url ?? 'unknown URL'}`);
    }

    if (mode === 'hold') {
      process.stdout.write('PUSH_SHUTDOWN_TEST_EXPO_REQUEST_HELD\n');
      return new Promise(() => {});
    }

    if (mode === 'success') {
      process.stdout.write('PUSH_SHUTDOWN_TEST_EXPO_REQUEST_SUCCEEDED\n');
      return new Response(JSON.stringify({ data: { status: 'ok' } }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    }

    if (mode === 'forbid') {
      process.stdout.write('PUSH_TEST_UNEXPECTED_PROVIDER_REQUEST\n');
      throw new Error('Provider requests are forbidden in the push opt-out test.');
    }

    if (mode === 'fail-once') {
      failOnceRequestCount += 1;
      if (failOnceRequestCount === 1) {
        process.stdout.write('PUSH_SHUTDOWN_TEST_EXPO_REQUEST_FAILED_ONCE\n');
        return new Response(JSON.stringify({ errors: [{ message: 'Synthetic temporary outage' }] }), {
          status: 503,
          headers: { 'content-type': 'application/json' },
        });
      }
      process.stdout.write('PUSH_SHUTDOWN_TEST_EXPO_REQUEST_SUCCEEDED\n');
      return new Response(JSON.stringify({ data: { status: 'ok' } }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    }

    throw new Error('Unknown isolated push-shutdown test fetch mode');
  };
}
