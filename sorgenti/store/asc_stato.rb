# Stato delle versioni su App Store Connect (solo lettura); con RILASCIA=1 rilascia la versione indicata se Apple l'ha approvata.
#   ruby asc_stato.rb [versione da rilasciare]
# Variabili: KEY_ID, ISSUER_ID (chiave in ~/private_keys/AuthKey_<KEY_ID>.p8), APP_ID (App Store Connect).
require 'openssl'
require 'json'
require 'base64'
require 'net/http'

KEY_ID = ENV.fetch('KEY_ID')
ISSUER_ID = ENV.fetch('ISSUER_ID')
APP_ID = ENV.fetch('APP_ID', '6834807545')
API = 'https://api.appstoreconnect.apple.com'

def jwt
  key = OpenSSL::PKey::EC.new(File.read(File.expand_path("~/private_keys/AuthKey_#{KEY_ID}.p8")))
  b64 = ->(s) { Base64.urlsafe_encode64(s, padding: false) }
  now = Time.now.to_i
  head = b64.(JSON.dump({ alg: 'ES256', kid: KEY_ID, typ: 'JWT' }))
  body = b64.(JSON.dump({ iss: ISSUER_ID, iat: now, exp: now + 900, aud: 'appstoreconnect-v1' }))
  der = key.sign(OpenSSL::Digest::SHA256.new, "#{head}.#{body}")
  sig = OpenSSL::ASN1.decode(der).value.map { |v| v.value.to_s(2).rjust(32, "\0") }.join
  "#{head}.#{body}.#{b64.(sig)}"
end

def call(method, path, data = nil)
  uri = URI(path.start_with?('http') ? path : API + path)
  req = { get: Net::HTTP::Get, post: Net::HTTP::Post }[method].new(uri)
  req['Authorization'] = "Bearer #{jwt}"
  if data
    req['Content-Type'] = 'application/json'
    req.body = JSON.dump(data)
  end
  res = Net::HTTP.start(uri.host, uri.port, use_ssl: true) { |h| h.request(req) }
  abort "App Store Connect #{method.upcase} #{path}: HTTP #{res.code}\n#{res.body}" unless res.code.to_i.between?(200, 299)
  res.body.to_s.empty? ? {} : JSON.parse(res.body)
end

versioni = call(:get, "/v1/apps/#{APP_ID}/appStoreVersions?filter[platform]=IOS&limit=10")['data']
puts 'Versioni:'
versioni.each do |v|
  a = v['attributes']
  b = call(:get, "/v1/appStoreVersions/#{v['id']}/build")['data']
  puts "  #{a['versionString']}: #{a['appStoreState']} (rilascio #{a['releaseType']}, creata #{a['createdDate']}, build #{b ? b['attributes']['version'] : '-'})"
end

invii = call(:get, "/v1/reviewSubmissions?filter[app]=#{APP_ID}&limit=10")['data']
puts 'Invii alla verifica:'
invii.each { |s| a = s['attributes']; puts "  #{s['id']}: #{a['state']} (inviato #{a['submittedDate']})" }

da_rilasciare = ARGV[0]
if ENV['RILASCIA'] == '1' && da_rilasciare
  v = versioni.find { |x| x['attributes']['versionString'] == da_rilasciare } or abort "Versione #{da_rilasciare} non trovata"
  stato = v['attributes']['appStoreState']
  abort "La #{da_rilasciare} non è ancora approvata (stato #{stato}): niente rilascio" unless stato == 'PENDING_DEVELOPER_RELEASE'
  call(:post, '/v1/appStoreVersionReleaseRequests', { data: { type: 'appStoreVersionReleaseRequests',
                                                             relationships: { appStoreVersion: { data: { type: 'appStoreVersions', id: v['id'] } } } } })
  puts "Versione #{da_rilasciare} rilasciata: sull'App Store compare entro qualche ora."
end
