// This is a guard against accidental I/O in trusted local fixtures, not an OS sandbox.
import { syncBuiltinESMExports } from 'node:module'
import net from 'node:net'
import http from 'node:http'
import https from 'node:https'
import dgram from 'node:dgram'
import dns from 'node:dns'
const deny=()=>{throw Error('offline validation')}
globalThis.fetch=deny
globalThis.WebSocket=class {constructor(){deny()}}
net.Socket.prototype.connect=net.connect=net.createConnection=net.Server.prototype.listen=deny
http.request=http.get=https.request=https.get=dgram.createSocket=deny
for(const api of [dns,dns.promises])for(const name of Object.keys(api))if(/^(lookup|resolve|reverse)/.test(name))api[name]=deny
syncBuiltinESMExports()
