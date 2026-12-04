"""Offline official SDK comparison, public scalar 1 and expired 2023 authorization."""
import hashlib, inspect, json
from pathlib import Path
from eth_account import Account
from eth_account.messages import encode_typed_data, _hash_eip191_message
from hyperliquid.utils import signing
nonce=1700000000000
fields=[{'name':'hyperliquidChain','type':'string'},{'name':'agentAddress','type':'address'},{'name':'agentName','type':'string'},{'name':'nonce','type':'uint64'}]
action={'type':'approveAgent','signatureChainId':'0x38','hyperliquidChain':'Testnet','agentAddress':'0x'+'2'*40,'agentName':f'StockPerpTest valid_until {nonce+1800000}','nonce':nonce}
payload=signing.user_signed_payload('HyperliquidTransaction:ApproveAgent',fields,action)
message=encode_typed_data(full_message=payload)
wallet=Account.from_key((1).to_bytes(32,'big'))
sig=wallet.sign_message(message)
fixture={'classification':'synthetic-offline-public-test-key-1-expired-2023','officialSource':'hyperliquid-python-sdk 0.23.0 user_signed_payload','sourceSha256':hashlib.sha256(Path(inspect.getfile(signing)).read_bytes()).hexdigest(),'action':action,'digest':'0x'+_hash_eip191_message(message).hex(),'signature':'0x'+sig.signature.hex(),'address':wallet.address.lower()}
Path('tests/fixtures/synthetic/execution/session-approval-vector.json').write_text(json.dumps(fixture,indent=2)+'\n')
print('Generated expired offline session approval vector from official SDK')
