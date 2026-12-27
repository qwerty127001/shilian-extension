/**
 * 真实上游解析服务冒烟测试。
 * 用法：node tests/live-parser.mjs [origin]
 * 默认 origin=https://lz.qaiu.top（上游公开节点，可能限流/样例失效）。
 * 解析成功的判定是「服务返回 success 且 directLink 为 http(s) URL」。
 * 随后对直链发起 1 KiB Range 探测并把状态码/Content-Type 打印出来（部分网盘要求
 * 解析器配套请求头，探测可能返回 403；这不影响“解析得到直链”的判定）。
 */
const origin = (process.argv[2] || process.env.PARSER_ORIGIN || 'https://lz.qaiu.top').replace(/\/+$/, '');
const samples = [
  {
    name: '123 网盘（带提取码、上游公开样例）',
    url: 'https://www.123pan.com/s/iaKtVv-6OECd.html',
    pwd: 'DcGe',
  },
  {
    name: '蓝奏云（上游公开样例）',
    url: 'https://wwsd.lanzoue.com/iLany1e9bbbi',
    pwd: '',
  },
  {
    name: '联想乐云（上游公开样例）',
    url: 'https://lecloud.lenovo.com/share/4DANWdRQsHHyiFB4a',
    pwd: '',
  },
];

function redact(url) {
  try {
    const u = new URL(url);
    return `${u.protocol}//${u.host}${u.pathname}${u.search ? '?…' : ''}`;
  } catch {
    return '<invalid>';
  }
}

async function testService() {
  const started = Date.now();
  const res = await fetch(`${origin}/v2/statisticsInfo`, {
    headers: { Referer: 'https://github.com/qaiu/netdisk-fast-download', 'User-Agent': 'Shilian-LiveCheck/1.0' },
    signal: AbortSignal.timeout(15_000),
  });
  const text = await res.text();
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    throw new Error(`统计接口不是 JSON（HTTP ${res.status}）: ${text.slice(0, 120)}`);
  }
  console.log(`服务在线: ${origin} · HTTP ${res.status} · ${Date.now() - started} ms · 累计解析 ${data?.data?.parserTotal ?? '?'} 次`);
}

async function trySample(sample) {
  const endpoint = `${origin}/json/parser?url=${encodeURIComponent(sample.url)}${sample.pwd ? `&pwd=${encodeURIComponent(sample.pwd)}` : ''}`;
  const started = Date.now();
  const res = await fetch(endpoint, {
    headers: { Referer: 'https://github.com/qaiu/netdisk-fast-download', 'User-Agent': 'Shilian-LiveCheck/1.0' },
    signal: AbortSignal.timeout(50_000),
  });
  const text = await res.text();
  let body;
  try {
    body = JSON.parse(text);
  } catch {
    throw new Error(`HTTP ${res.status} 非 JSON: ${text.slice(0, 160)}`);
  }
  if (!body?.success || body?.code !== 200) {
    throw new Error(`HTTP ${res.status}: ${String(body?.msg || '解析失败').slice(0, 260)}`);
  }
  const data = body.data || {};
  const directLink = data.directLink || data.url || data.downloadUrl;
  if (!/^https?:\/\//i.test(directLink || '')) throw new Error('响应没有 http(s) 直链');
  const record = {
    name: sample.name,
    elapsedMs: Date.now() - started,
    fileName: data.fileInfo?.fileName || data.fileName || '',
    expires: data.expires || '',
    directLink,
  };
  // 只拉取前 1 KiB 探测直链行为，不下载完整文件。403/头校验失败也算解析成功，
  // 因为扩展会在结果面板提示此类直链需要配套请求头。
  const probe = await fetch(directLink, {
    headers: { Range: 'bytes=0-1023', 'User-Agent': 'Mozilla/5.0 Shilian-LiveCheck/1.0' },
    redirect: 'follow',
    signal: AbortSignal.timeout(25_000),
  });
  let received = 0;
  try {
    const reader = probe.body?.getReader();
    if (reader) {
      const chunk = await reader.read();
      received = chunk.value?.byteLength || 0;
      await reader.cancel();
    }
  } catch {
    // The status line is enough even if the body stream is cancelled oddly.
  }
  return { ...record, httpStatus: probe.status, contentType: probe.headers.get('content-type') || '', received };
}

await testService();
let success = 0;
const failures = [];
for (const sample of samples) {
  try {
    const result = await trySample(sample);
    success += 1;
    console.log(`✓ ${sample.name}`);
    console.log(`  文件: ${result.fileName || '(未提供)'} · 解析 ${result.elapsedMs} ms · 有效期文本: ${result.expires || '(未提供)'}`);
    console.log(`  直链: ${redact(result.directLink)} · 探测 HTTP ${result.httpStatus} · ${result.contentType} · 已读取 ${result.received} bytes`);
  } catch (error) {
    failures.push(`${sample.name}: ${error.message}`);
    console.log(`· ${sample.name} 暂不可用: ${error.message}`);
  }
}
if (!success) {
  console.error('\n✗ 所有公共样例均未解析成功。可能是公共节点限流、样例分享失效或上游接口变化；请稍后重试或测试自建实例。');
  console.error(failures.join('\n'));
  process.exitCode = 1;
} else {
  console.log(`\n✓ 真实上游验证通过 ${success}/${samples.length} 条`);
}
