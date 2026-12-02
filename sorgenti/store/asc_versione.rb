# Prepara una nuova versione dell'app su App Store Connect (API, stessa chiave della build iOS); la invia alla verifica solo con INVIA=1:
#   - crea la versione (se manca) con rilascio manuale
#   - testi in italiano da sorgenti/store/testi-store.md: descrizione App Store, novità, note per la verifica
#   - screenshot iPhone 6,9" (sorgenti/store/screenshot/iphone69_*.png), al posto di quelli già caricati
#   - collega l'ultima build elaborata con quel numero di versione
#   ruby asc_versione.rb 1.1
# Variabili: KEY_ID, ISSUER_ID (chiave in ~/private_keys/AuthKey_<KEY_ID>.p8), APP_ID (App Store Connect).
require 'openssl'
require 'json'
require 'base64'
require 'net/http'
require 'digest'

KEY_ID = ENV.fetch('KEY_ID')
ISSUER_ID = ENV.fetch('ISSUER_ID')
APP_ID = ENV.fetch('APP_ID', '6834807545')
API = 'https://api.appstoreconnect.apple.com'
QUI = File.dirname(File.expand_path(__FILE__))
VERSIONE = ARGV[0] or abort 'Uso: ruby asc_versione.rb <versione, es. 1.1>'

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

def call(method, path, data = nil, allow404: false)
  uri = URI(path.start_with?('http') ? path : API + path)
  req = { get: Net::HTTP::Get, post: Net::HTTP::Post, patch: Net::HTTP::Patch, delete: Net::HTTP::Delete }[method].new(uri)
  req['Authorization'] = "Bearer #{jwt}"
  if data
    req['Content-Type'] = 'application/json'
    req.body = JSON.dump(data)
  end
  res = Net::HTTP.start(uri.host, uri.port, use_ssl: true) { |h| h.request(req) }
  return nil if allow404 && res.code.to_i == 404
  abort "App Store Connect #{method.upcase} #{path}: HTTP #{res.code}\n#{res.body}" unless res.code.to_i.between?(200, 299)
  res.body.to_s.empty? ? {} : JSON.parse(res.body)
end

# Blocco di testo ``` dopo il titolo indicato in testi-store.md
def testo(titolo)
  md = File.read(File.join(QUI, 'testi-store.md'))
  i = md.index(titolo) or abort "Titolo non trovato in testi-store.md: #{titolo}"
  a = md.index("```\n", i) + 4
  md[a...md.index("```", a)].strip
end

def carica_screenshot(set_id, file)
  bytes = File.binread(file)
  made = call(:post, '/v1/appScreenshots', { data: { type: 'appScreenshots', attributes: { fileName: File.basename(file), fileSize: bytes.bytesize },
                                                    relationships: { appScreenshotSet: { data: { type: 'appScreenshotSets', id: set_id } } } } })['data']
  (made['attributes']['uploadOperations'] || []).each do |op|
    uri = URI(op['url'])
    req = Net::HTTP.const_get(op['method'].capitalize).new(uri)
    (op['requestHeaders'] || []).each { |h| req[h['name']] = h['value'] }
    req.body = bytes.byteslice(op['offset'], op['length'])
    res = Net::HTTP.start(uri.host, uri.port, use_ssl: true) { |h| h.request(req) }
    abort "Caricamento screenshot: HTTP #{res.code}" unless res.code.to_i.between?(200, 299)
  end
  call(:patch, "/v1/appScreenshots/#{made['id']}", { data: { type: 'appScreenshots', id: made['id'], attributes: { uploaded: true, sourceFileChecksum: Digest::MD5.hexdigest(bytes) } } })
end

# 1. versione
vers = call(:get, "/v1/apps/#{APP_ID}/appStoreVersions?filter[platform]=IOS&filter[versionString]=#{VERSIONE}")['data']
ver = vers.first
if ver
  puts "Versione #{VERSIONE}: già presente (#{ver['attributes']['appStoreState']})"
else
  ver = call(:post, '/v1/appStoreVersions', { data: { type: 'appStoreVersions', attributes: { platform: 'IOS', versionString: VERSIONE, releaseType: 'MANUAL' },
                                                      relationships: { app: { data: { type: 'apps', id: APP_ID } } } } })['data']
  puts "Versione #{VERSIONE}: creata"
end
call(:patch, "/v1/appStoreVersions/#{ver['id']}", { data: { type: 'appStoreVersions', id: ver['id'], attributes: { releaseType: 'MANUAL' } } })

# 2. testi in italiano
loc = call(:get, "/v1/appStoreVersions/#{ver['id']}/appStoreVersionLocalizations")['data'].find { |l| l['attributes']['locale'].start_with?('it') }
abort 'Localizzazione italiana non trovata' unless loc
call(:patch, "/v1/appStoreVersionLocalizations/#{loc['id']}", { data: { type: 'appStoreVersionLocalizations', id: loc['id'], attributes: {
  description: testo('## Descrizione completa – App Store'), whatsNew: testo("## Novità della versione #{VERSIONE}") } } })
puts 'Descrizione e novità aggiornate'

# 3. screenshot iPhone 6,9"
sets = call(:get, "/v1/appStoreVersionLocalizations/#{loc['id']}/appScreenshotSets")['data']
set = sets.find { |s| s['attributes']['screenshotDisplayType'] == 'APP_IPHONE_67' }
if set
  call(:get, "/v1/appScreenshotSets/#{set['id']}/appScreenshots")['data'].each { |s| call(:delete, "/v1/appScreenshots/#{s['id']}") }
else
  set = call(:post, '/v1/appScreenshotSets', { data: { type: 'appScreenshotSets', attributes: { screenshotDisplayType: 'APP_IPHONE_67' },
                                                       relationships: { appStoreVersionLocalization: { data: { type: 'appStoreVersionLocalizations', id: loc['id'] } } } } })['data']
end
files = Dir[File.join(QUI, 'screenshot', 'iphone69_*.png')].sort
files.each { |f| carica_screenshot(set['id'], f) }
puts "Screenshot iPhone caricati: #{files.size}"

# 4. note per la verifica
rd = (call(:get, "/v1/appStoreVersions/#{ver['id']}/appStoreReviewDetail", allow404: true) || {})['data']
note = testo('## Note per la verifica di Apple')
if rd
  call(:patch, "/v1/appStoreReviewDetails/#{rd['id']}", { data: { type: 'appStoreReviewDetails', id: rd['id'], attributes: { notes: note, demoAccountRequired: false } } })
else
  # contatti copiati dalla versione precedente (non scritti nel repo)
  prec = call(:get, "/v1/apps/#{APP_ID}/appStoreVersions?filter[platform]=IOS&limit=10")['data'].find { |v| v['id'] != ver['id'] }
  old = prec && (call(:get, "/v1/appStoreVersions/#{prec['id']}/appStoreReviewDetail", allow404: true) || {})['data']
  contatti = old ? old['attributes'].slice('contactFirstName', 'contactLastName', 'contactEmail', 'contactPhone') : {}
  call(:post, '/v1/appStoreReviewDetails', { data: { type: 'appStoreReviewDetails', attributes: contatti.merge('notes' => note, 'demoAccountRequired' => false),
                                                     relationships: { appStoreVersion: { data: { type: 'appStoreVersions', id: ver['id'] } } } } })
end
puts 'Note per la verifica aggiornate'

# 5. build
builds = call(:get, "/v1/builds?filter[app]=#{APP_ID}&filter[preReleaseVersion.version]=#{VERSIONE}&filter[processingState]=VALID&sort=-uploadedDate&limit=1")['data']
if builds.empty?
  puts "Nessuna build #{VERSIONE} elaborata: rilanciare quando la build è pronta"
else
  b = builds.first
  call(:patch, "/v1/appStoreVersions/#{ver['id']}/relationships/build", { data: { type: 'builds', id: b['id'] } })
  puts "Build collegata: #{b['attributes']['version']}"
end

# 6. invio alla verifica (solo con INVIA=1): richiesta di verifica con la versione, rilascio manuale dopo l'approvazione
if ENV['INVIA'] == '1'
  abort 'Niente invio: manca la build' if builds.empty?
  aperte = call(:get, "/v1/reviewSubmissions?filter[app]=#{APP_ID}&filter[platform]=IOS&filter[state]=READY_FOR_REVIEW,WAITING_FOR_REVIEW,IN_REVIEW,UNRESOLVED_ISSUES")['data']
  if aperte.any? { |r| r['attributes']['state'] != 'READY_FOR_REVIEW' }
    puts "Invio già fatto: #{aperte.map { |r| r['attributes']['state'] }.join(', ')}"
  else
    rs = aperte.first || call(:post, '/v1/reviewSubmissions', { data: { type: 'reviewSubmissions', attributes: { platform: 'IOS' },
                                                                        relationships: { app: { data: { type: 'apps', id: APP_ID } } } } })['data']
    voci = call(:get, "/v1/reviewSubmissions/#{rs['id']}/items")['data']
    if voci.empty?
      call(:post, '/v1/reviewSubmissionItems', { data: { type: 'reviewSubmissionItems', relationships: {
        reviewSubmission: { data: { type: 'reviewSubmissions', id: rs['id'] } }, appStoreVersion: { data: { type: 'appStoreVersions', id: ver['id'] } } } } })
    end
    r = call(:patch, "/v1/reviewSubmissions/#{rs['id']}", { data: { type: 'reviewSubmissions', id: rs['id'], attributes: { submitted: true } } })['data']
    puts "Inviata alla verifica: #{r['attributes']['state']}"
  end
end
