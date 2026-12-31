import test from 'node:test';
import assert from 'node:assert/strict';
import { createExample } from '../src/swap-example.mjs';
import { registerRouter } from '../src/routers.mjs';

const address = digit => '0x' + digit.repeat(40);
const recipient = address('1'), other = address('2'), to = address('3');
const input = { token: address('4'), amount: '100000000' };
const output = { token: address('5'), amount: '10000', minimumAmount: '9950' };
const decoded = { action:'swap', tokenIn:input.token, tokenOut:output.token, amountIn:input.amount,
  amountOutMinimum:output.minimumAmount, deadline:1500 };
registerRouter({ id:'test', deployments:{[to]:[8453]}, decode:data =>
  data === '0xff' ? null : { ...decoded, recipient:data } });
function sample() {
  return { quote:{chainId:8453, blockNumber:10, createdAt:1000, expiresAt:1120, spender:to, input, output, quoteId:'private'},
    swap:{chainId:8453, to, data:recipient, value:'0'}, recipient, changedData:other };
}
test('one build shared across visitors, absolute expiry, no raw transaction or quote ID', async () => {
  let now = 1000000, calls = 0;
  const run = createExample('test', async () => { calls++; return sample(); }, () => now);
  const [a,b] = await Promise.all([run(),run()]);
  assert.deepEqual(a,b);
  assert.equal(a.original.verdict,'GO');
  assert.equal(a.changed.verdict,'STOP');
  assert.equal(a.changed.recipient,other);
  assert.doesNotMatch(JSON.stringify(a),/private|"data"/);
  now += 119000;
  assert.equal((await run()).remainingMs,1000);
  assert.equal(calls,1);
  now += 1000;
  await assert.rejects(run());
  assert.equal(calls,2);
});
test('unverifiable builds and stale quotes never produce GO', async () => {
  for (const patch of [{swap:{...sample().swap,to:other}}, {changedData:'0xff'},
    {quote:{...sample().quote,output:{...output,minimumAmount:'9949'}}},
    {quote:{...sample().quote,input:{...input,amount:'1'}}},
    {quote:{...sample().quote,stale:true}}, {swap:{...sample().swap,value:'1'}}]) {
    await assert.rejects(createExample('test',async()=>({...sample(),...patch}),()=>1000000));
  }
});
test('checks the original independently and limits retries on failure', async () => {
  const wrong = createExample('test',async()=>({...sample(),recipient:address("6")}),()=>1000000);
  assert.equal((await wrong()).original.verdict,'STOP');
  let calls=0;
  const run = createExample('test',async()=>{calls++; throw Error('offline')},()=>1000000);
  await assert.rejects(run());
  await assert.rejects(run());
  assert.equal(calls,1);
});
test('exposes only the quoted pool path and the verified router', async () => {
  const fixture = sample();
  const hop = { dex:'test-dex', tokenInSymbol:'USDC', tokenOutSymbol:'WETH',
    pool:address('7'), poolId:null, tokenInLogo:'private' };
  fixture.quote.routes = [{ hops:[hop] }, { hops:[{...hop, pool:'invalid', poolId:'0x'+'8'.repeat(64)}] }];
  const result = await createExample('test',async()=>fixture,()=>1000000)();
  assert.equal(result.router,to);
  assert.deepEqual(result.paths[0],[{ dex:'test-dex',tokenIn:'USDC',tokenOut:'WETH',pool:hop.pool,poolId:'' }]);
  assert.equal(result.paths[1][0].pool,'');
  assert.equal(result.paths[1][0].poolId,'0x'+'8'.repeat(64));
  assert.doesNotMatch(JSON.stringify(result),/private/);
});
