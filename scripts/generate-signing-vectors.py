"""OFFLINE ONLY. Uses public test scalar 1; NEVER use this key for funds.
Run in an isolated venv with hyperliquid-python-sdk==0.23.0.
No network, wallet, address lookup or Exchange request is made.
"""
import hashlib
import importlib.metadata
import inspect
import json
from pathlib import Path
from eth_account import Account
from eth_account.messages import encode_typed_data, _hash_eip191_message
from hyperliquid.utils import signing

wallet = Account.from_key((1).to_bytes(32, 'big'))
nonce = 1700000000000
expires = nonce + 60000
cloid = '0x0123456789abcdef0123456789abcdef'
def order(asset, price, size, reduce=False):
    return {'type': 'order', 'orders': [{'a': asset, 'b': not reduce, 'p': price, 's': size, 'r': reduce, 't': {'limit': {'tif': 'Gtc'}}, 'c': cloid}], 'grouping': 'na'}
actions = [
    ('btc-order', order(0, '60000', '0.001')),
    ('xyz-order', order(750002, '160.25', '3.125')),
    ('reduce-only', order(750002, '160', '1', True)),
    ('cancel-u64', {'type': 'cancel', 'cancels': [{'a': 750002, 'o': 620004671859}]}),
    ('cancel-f', {'type': 'cancel', 'cancels': [{'a': 0, 'o': 9007199254740991}], 'f': True}),
    ('cancel-cloid', {'type': 'cancelByCloid', 'cancels': [{'asset': 750002, 'cloid': cloid}]}),
]
rows=[]
for name, action in actions:
    action_hash = signing.action_hash(action, None, nonce, expires)
    data = signing.l1_payload(signing.construct_phantom_agent(action_hash, False))
    encoded = encode_typed_data(full_message=data)
    signed = wallet.sign_message(encoded)
    mainnet = signing.l1_payload(signing.construct_phantom_agent(action_hash, True))
    rows.append({'name': name, 'action': action, 'nonce': nonce, 'expiresAfter': expires,
                 'connectionId': '0x'+action_hash.hex(),
                 'digest': '0x'+_hash_eip191_message(encoded).hex(),
                 'mainnetDigest': '0x'+_hash_eip191_message(encode_typed_data(full_message=mainnet)).hex(),
                 'signature': '0x'+signed.signature.hex(),
                 'recoveredAddress': Account.recover_message(encoded, signature=signed.signature).lower(),
                 'noExpiryConnectionId': '0x'+signing.action_hash(action, None, nonce, None).hex()})
source = Path(inspect.getfile(signing))
fixture = {'classification': 'synthetic-offline-public-test-key-1-expired-2023',
    'officialSource': 'https://github.com/hyperliquid-dex/hyperliquid-python-sdk',
    'versions': {name: importlib.metadata.version(name) for name in ['hyperliquid-python-sdk','eth-account','eth-utils','msgpack']},
    'officialSigningSourceSha256': hashlib.sha256(source.read_bytes()).hexdigest(),
    'vectors': rows}
path=Path('tests/fixtures/synthetic/execution/signing-vectors.json')
path.write_text(json.dumps(fixture, indent=2)+'\n')
print(f'Generated {len(rows)} offline vectors; source SHA256 {fixture["officialSigningSourceSha256"]}')
