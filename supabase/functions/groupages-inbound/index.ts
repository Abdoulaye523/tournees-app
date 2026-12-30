// Fonction Edge : réception du mail quotidien « Préparation du jour » (tableau collé en IMAGE).
// Deux façons de l'appeler :
//  1) Resend « réception d'e-mails » (le mail est transféré à l'adresse de réception Resend) : webhook email.received, URL de la forme
//     .../functions/v1/groupages-inbound?s=<INGEST_SECRET> ; la fonction récupère les pièces jointes via l'API Resend (secret RESEND_RECEIVE_KEY, clé Resend « Full access » ; à défaut RESEND_API_KEY).
//  2) Power Automate (POST JSON) avec l'en-tête  x-ingest-secret: <INGEST_SECRET>.
//     Corps : { subject, receivedDateTime, attachments: [{ name, contentType, contentBytes(base64) }] }
// Chaque grande image du mail est lue par Claude (vision) -> lignes { groupage, transporteur, date_chargement, poids } -> table groupages
// (upsert par groupage + date de chargement ; la saisie admin — heures, CMR — n'est jamais écrasée).
// Secrets à définir (Supabase > Edge Functions > Secrets) : INGEST_SECRET, ANTHROPIC_API_KEY (option : ANTHROPIC_MODEL).
// À déployer avec « Verify JWT » DÉSACTIVÉ (l'authentification se fait par le secret).
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'

const json = (b: unknown, s = 200) => new Response(JSON.stringify(b), { status: s, headers: { 'Content-Type': 'application/json' } })

type Ligne = { groupage: string; date_chargement: string; transporteur: string; poids: number }

// Lecture d'une image par Claude : lignes du tableau, ou [] si l'image n'est pas un tableau de préparation (logo, photo)
async function lireImage(img: { contentType?: string; contentBytes?: string }): Promise<Partial<Ligne>[]> {
  const r = await fetch('https://api.anthropic.com/v1/messages', {
    method: 'POST',
    headers: { 'x-api-key': Deno.env.get('ANTHROPIC_API_KEY') || '', 'anthropic-version': '2023-06-01', 'content-type': 'application/json' },
    body: JSON.stringify({
      model: Deno.env.get('ANTHROPIC_MODEL') || 'claude-sonnet-5-5',
      max_tokens: 4000,
      messages: [{ role: 'user', content: [
        { type: 'image', source: { type: 'base64', media_type: (img.contentType || 'image/png').split(';')[0], data: img.contentBytes } },
        { type: 'text', text: 'Capture d\'un tableau de préparation. Pour CHAQUE ligne de données, relève : la date de la première colonne (CharDeDat, jj/mm/aaaa), le numéro de groupage, le nom du transporteur et le poids (Tot.EUT). Recopie les valeurs exactement, sans rien inventer ; ignore la ligne de filtres sous l\'en-tête. Si l\'image n\'est pas un tableau de ce type (logo, photo, signature), réponds []. Réponds UNIQUEMENT par un tableau JSON, sans texte autour ni balises, au format : [{"date_chargement":"AAAA-MM-JJ","groupage":"210807","transporteur":"MAUFFREY","poids":32.8}] (poids = colonne Tot.EUT, nombre avec point décimal).' },
      ] }],
    }),
  })
  if (!r.ok) throw new Error(`Claude ${r.status} : ${(await r.text()).slice(0, 300)}`)
  const out = await r.json()
  const txt: string = (out.content || []).filter((c: { type: string }) => c.type === 'text').map((c: { text: string }) => c.text).join('')
  try { return JSON.parse(txt.slice(txt.indexOf('['), txt.lastIndexOf(']') + 1)) } catch { throw new Error(`Réponse illisible : ${txt.slice(0, 200)}`) }
}

Deno.serve(async (req) => {
  if (req.method !== 'POST') return json({ error: 'POST uniquement' }, 405)
  const secret = Deno.env.get('INGEST_SECRET')
  const given = req.headers.get('x-ingest-secret') || new URL(req.url).searchParams.get('s')
  if (!secret || given !== secret) return json({ error: 'Non autorisé' }, 401)
  try {
    const b = await req.json()
    let atts: { name?: string; contentType?: string; contentBytes?: string }[] = Array.isArray(b.attachments) ? b.attachments : []
    if (b.type === 'email.received') {
      // webhook Resend : seules les métadonnées sont fournies, on télécharge les images
      const subj = String(b.data?.subject || '')
      if (!/pr[ée]paration du jour/i.test(subj)) return json({ ignored: 'objet sans rapport', subject: subj })
      const key = Deno.env.get('RESEND_RECEIVE_KEY') || Deno.env.get('RESEND_API_KEY') || '' // clé « Full access » nécessaire pour lire les mails reçus
      const lr = await fetch(`https://api.resend.com/emails/receiving/${b.data.email_id}/attachments`, { headers: { Authorization: `Bearer ${key}` } })
      if (!lr.ok) return json({ error: 'Pièces jointes Resend illisibles', detail: (await lr.text()).slice(0, 300) }, 502)
      const lj = await lr.json()
      const list: { filename?: string; content_type?: string; download_url?: string }[] = Array.isArray(lj) ? lj : (lj.data?.data || lj.data || [])
      atts = []
      for (const a of list) {
        if (!/^image\//i.test(a.content_type || '') || !a.download_url) continue
        const fr = await fetch(a.download_url); if (!fr.ok) continue
        const buf = new Uint8Array(await fr.arrayBuffer()); let bin = ''
        for (let i = 0; i < buf.length; i += 0x8000) bin += String.fromCharCode(...buf.subarray(i, i + 0x8000))
        atts.push({ name: a.filename, contentType: a.content_type, contentBytes: btoa(bin) })
      }
      b.subject = subj
    }
    // Un logo peut peser plus lourd que le tableau, et un mail peut contenir plusieurs tableaux : toutes les grandes images sont lues
    // (les icônes de signature font moins de 8 Ko) ; une image qui n'est pas un tableau de préparation ne donne aucune ligne.
    const imgs = atts.filter(a => /^image\/(png|jpe?g|webp|gif)/i.test(a.contentType || '') && a.contentBytes)
      .sort((x, y) => (y.contentBytes!.length) - (x.contentBytes!.length))
    if (!imgs.length) return json({ error: 'Aucune image dans le mail' }, 400)
    const grandes = imgs.filter(a => a.contentBytes!.length * 0.75 >= 8000).slice(0, 8)
    const lues = await Promise.allSettled((grandes.length ? grandes : imgs.slice(0, 1)).map(lireImage))
    const erreurs = lues.flatMap(x => x.status === 'rejected' ? [String(x.reason?.message || x.reason)] : [])

    // regroupement par groupage + date (un groupage = un transporteur ; plusieurs lignes d'un même tableau = poids additionnés).
    // Le même groupage dans deux tableaux du mail n'est compté qu'une fois.
    const m = new Map<string, Ligne>()
    for (const x of lues) {
      if (x.status !== 'fulfilled') continue
      const parImage = new Map<string, Ligne>()
      for (const l of x.value) {
        const g = String(l.groupage || '').replace(/\D/g, '')
        let d = String(l.date_chargement || '').trim().slice(0, 10)
        const fr = d.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/); if (fr) d = `${fr[3]}-${fr[2].padStart(2, '0')}-${fr[1].padStart(2, '0')}` // jj/mm/aaaa tolérée
        if (!g || !/^\d{4}-\d{2}-\d{2}$/.test(d)) continue
        const k = `${g}|${d}`
        const cur = parImage.get(k) || { groupage: g, date_chargement: d, transporteur: String(l.transporteur || '').trim(), poids: 0 }
        cur.poids += Number(l.poids) || 0
        if (!cur.transporteur) cur.transporteur = String(l.transporteur || '').trim()
        parImage.set(k, cur)
      }
      for (const [k, v] of parImage) if (!m.has(k)) m.set(k, v)
    }
    // Une réponse cite souvent d'anciens tableaux : les chargements de plus de 4 jours sont écartés s'il y en a de plus récents
    const limite = new Date(Date.now() - 4 * 86400000).toISOString().slice(0, 10)
    if ([...m.values()].some(x => x.date_chargement >= limite)) for (const [k, v] of m) if (v.date_chargement < limite) m.delete(k)
    const rows = [...m.values()].map(x => ({ ...x, poids: Math.round(x.poids * 100) / 100, source: 'mail', updated_at: new Date().toISOString() }))
    if (!rows.length) return erreurs.length ? json({ error: 'Lecture de l\'image impossible', detail: erreurs }, 502) : json({ error: 'Aucune ligne lue', subject: b.subject }, 422)

    const sb = createClient(Deno.env.get('SUPABASE_URL')!, (Deno.env.get('SB_SECRET_KEY') || Deno.env.get('SUPABASE_SERVICE_ROLE_KEY'))!)
    // upsert : seules transporteur et poids sont mises à jour, jamais heures ni CMR
    const { error } = await sb.from('groupages').upsert(rows, { onConflict: 'groupage,date_chargement' })
    if (error) return json({ error: error.message }, 500)
    // image en échec : les lignes lues sont gardées, et l'erreur 502 fait renvoyer le mail par Resend
    if (erreurs.length) return json({ error: 'Lecture partielle', detail: erreurs, groupages: rows.length }, 502)
    return json({ ok: true, groupages: rows.length, rows })
  } catch (e) {
    return json({ error: String((e as Error).message || e) }, 500)
  }
})
