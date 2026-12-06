// An unlisted loopback-only endpoint for isolated provider protocol tests.
export function awsFixtureEndpoint() {
  const endpoint=process.env.CLAIM_AWS_FIXTURE_ENDPOINT;
  if(!endpoint)return undefined;
  const url=new URL(endpoint),origin=new URL(process.env.BETTER_AUTH_URL??'https://invalid.example');
  if(url.protocol!=='http:'||url.username||url.password||url.pathname!=='/'||url.search||url.hash||
      !['127.0.0.1','localhost','host.docker.internal'].includes(url.hostname)||
      !['127.0.0.1','localhost'].includes(origin.hostname)) {
    throw new Error('AWS fixture endpoint requires a disposable loopback Claim build.');
  }
  return url.origin;
}
