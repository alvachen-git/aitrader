import { posix } from 'node:path';
import ts from 'typescript';

const l1File = 'packages/execution-client/src/wallet/l1.ts';
const agentFile = 'packages/execution-client/src/wallet/session-agent.ts';
const signerFile = 'packages/execution-client/src/wallet/signer.ts';
const binanceFrames = [
  'packages/hyperliquid-adapter/src/wallet/binance-frame.ts',
  'packages/execution-client/src/wallet/binance-frame.ts',
];
const roots = {
  '@stockperp/web': 'apps/web',
  '@stockperp/testnet-web': 'apps/testnet-web',
  '@stockperp/domain': 'packages/domain',
  '@stockperp/hyperliquid-adapter': 'packages/hyperliquid-adapter',
  '@stockperp/execution-domain': 'packages/execution-domain',
  '@stockperp/execution-client': 'packages/execution-client',
  '@stockperp/trading-ui': 'packages/trading-ui',
  '@stockperp/execution-profile': 'packages/execution-profile',
  '@stockperp/mainnet-web': 'apps/mainnet-web',
};
function family(file: string) {
  if (
    ['apps/web/', 'packages/domain/', 'packages/hyperliquid-adapter/'].some((root) =>
      file.startsWith(root),
    )
  )
    return 's1';
  if (
    [
      'apps/testnet-web/',
      'apps/mainnet-web/',
      'packages/execution-domain/',
      'packages/execution-client/',
      'packages/execution-profile/',
      'packages/trading-ui/',
    ].some((root) => file.startsWith(root))
  )
    return 's2';
  return 'unknown';
}
export function inspectSourceBoundary(file: string, text: string): string[] {
  const violations: string[] = [];
  const add = (message: string) => violations.push(`${file}: ${message}`);
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);
  const transport = [
    'packages/hyperliquid-adapter/src/http.ts',
    'packages/execution-client/src/http.ts',
  ].includes(file);
  function checkModule(path: string) {
    if (
      (path.includes('execution-profile/src/') ||
        path === '@stockperp/execution-profile/release') &&
      !file.endsWith('next.config.ts') &&
      !file.startsWith('packages/execution-profile/')
    )
      add('profile implementation must only be selected by the build');
    if (
      /^(node:)?(http|https|http2|net|tls|dgram)$/.test(path) ||
      ['axios', 'undici', 'node-fetch', 'ws'].includes(path)
    )
      add('network module bypasses the guarded transports');
    if (
      path.startsWith('@binance/') &&
      (!binanceFrames.includes(file) || path !== '@binance/w3w-ethereum-provider')
    )
      add('Binance SDK must stay inside the disposable wallet frame');
    if (
      path === '@nktkas/hyperliquid' ||
      (/hyperliquid\/(api\/exchange|signing)/.test(path) &&
        !(file === l1File && path === '@nktkas/hyperliquid/signing')) ||
      (/viem\/accounts/.test(path) && !(file === agentFile && path === 'viem/accounts'))
    )
      add('disallowed SDK/signing import');
    if (
      (file.startsWith('apps/') || family(file) === 's2') &&
      path.startsWith('@nktkas/') &&
      !(file === l1File && path === '@nktkas/hyperliquid/signing')
    )
      add('SDK not enabled in this capability package');
    if (
      path.startsWith('viem') &&
      !(
        (file === signerFile && path === 'viem') ||
        (file === agentFile && path === 'viem/accounts')
      )
    )
      add('viem is restricted to signature recovery');
    const packageEntry = Object.entries(roots).find(
      ([name]) => path === name || path.startsWith(name + '/'),
    );
    const target = path.startsWith('.')
      ? posix.normalize(posix.join(posix.dirname(file), path))
      : packageEntry
        ? packageEntry[1] + '/'
        : path;
    if (family(target) !== 'unknown' && family(file) !== family(target))
      add('cross-environment module dependency');
    if (
      file.startsWith('packages/execution-domain/') &&
      (target.startsWith('apps/') ||
        target.startsWith('packages/hyperliquid-') ||
        target.startsWith('packages/execution-client/') ||
        target.startsWith('packages/trading-ui/'))
    )
      add('pure execution domain depends on runtime');
  }
  function visit(node: ts.Node) {
    if (
      (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) &&
      node.moduleSpecifier &&
      ts.isStringLiteral(node.moduleSpecifier)
    ) {
      checkModule(node.moduleSpecifier.text);
      const module = node.moduleSpecifier.text;
      if (module === 'viem/accounts') {
        const clause = ts.isImportDeclaration(node) ? node.importClause : undefined;
        const bindings = clause?.namedBindings;
        if (
          !bindings ||
          !ts.isNamedImports(bindings) ||
          clause?.name ||
          bindings.elements.some(
            (item) =>
              !['generatePrivateKey', 'privateKeyToAccount'].includes(
                (item.propertyName ?? item.name).text,
              ),
          )
        )
          add('only ephemeral session key imports are allowed');
      }
      if (module === '@nktkas/hyperliquid/signing' || module === 'viem') {
        const allowed = module === 'viem' ? 'recoverTypedDataAddress' : 'createL1ActionHash';
        const bindings = ts.isImportDeclaration(node)
          ? node.importClause?.namedBindings
          : undefined;
        if (
          !bindings ||
          !ts.isNamedImports(bindings) ||
          (ts.isImportDeclaration(node) && node.importClause?.name) ||
          bindings.elements.some((item) => (item.propertyName ?? item.name).text !== allowed)
        )
          add('only the named ' + allowed + ' import is allowed');
      }
    }
    if (
      ts.isCallExpression(node) &&
      (node.expression.kind === ts.SyntaxKind.ImportKeyword ||
        (ts.isIdentifier(node.expression) && node.expression.text === 'require'))
    ) {
      const arg = node.arguments[0];
      if (arg && ts.isStringLiteral(arg)) {
        checkModule(arg.text);
        if (arg.text === 'viem' || arg.text === '@nktkas/hyperliquid/signing')
          add('dynamic crypto capability import is forbidden');
      } else add('computed module import cannot be checked');
    }
    if (
      ts.isIdentifier(node) &&
      [
        'ExchangeClient',
        'signL1Action',
        'signUserSignedAction',
        'createWalletClient',
        'sendRawTransaction',
        'signTypedData',
        'signMessage',
        'privateKeyToAccount',
        'sendTransaction',
      ].includes(node.text) &&
      !(file === agentFile && ['signTypedData', 'privateKeyToAccount'].includes(node.text))
    )
      add('disallowed execution primitive ' + node.text);
    if (
      (ts.isIdentifier(node) || ts.isStringLiteral(node)) &&
      !transport &&
      ['fetch', 'XMLHttpRequest', 'sendBeacon'].includes(node.text) &&
      !(file === agentFile && ['signTypedData', 'privateKeyToAccount'].includes(node.text))
    )
      add('network access outside guarded HTTP transport');
    if (
      ![
        'packages/hyperliquid-adapter/src/quotes/socket.ts',
        'packages/execution-client/src/execution-stream.ts',
        'packages/execution-client/src/market-stream.ts',
        'packages/execution-client/src/exchange-socket.ts',
        'packages/execution-client/src/socket-budget.ts',
      ].includes(file) &&
      ts.isNewExpression(node) &&
      ts.isIdentifier(node.expression) &&
      node.expression.text === 'WebSocket'
    )
      add('WS construction outside guarded quote socket');
    if (
      ts.isStringLiteral(node) &&
      (file.startsWith('apps/testnet-web/') ||
        file === 'packages/execution-profile/src/testnet.ts') &&
      /(?:https|wss):\/\/api\.hyperliquid\.xyz/.test(node.text)
    )
      add('mainnet URL inside testnet package');
    if (
      ts.isStringLiteral(node) &&
      (file.startsWith('apps/mainnet-web/') ||
        file === 'packages/execution-profile/src/mainnet.ts') &&
      /(?:https|wss):\/\/api\.hyperliquid-testnet\.xyz/.test(node.text)
    )
      add('testnet URL inside mainnet package');
    ts.forEachChild(node, visit);
  }
  visit(source);
  return violations;
}
export function inspectPackageBoundary(
  path: string,
  manifest: { dependencies?: Record<string, string> },
) {
  return Object.keys(manifest.dependencies ?? {}).flatMap((dependency) =>
    (path === 'packages/hyperliquid-adapter' &&
      ['@nktkas/hyperliquid', '@binance/w3w-ethereum-provider'].includes(dependency)) ||
    (path === 'packages/execution-client' &&
      ['@nktkas/hyperliquid', '@binance/w3w-ethereum-provider', 'viem'].includes(dependency))
      ? []
      : inspectSourceBoundary(path + '/package.ts', `import '${dependency}';`),
  );
}
