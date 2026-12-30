import toast from 'react-hot-toast'
import { supabase } from './supabase'

const jourFr = d => d.split('-').reverse().slice(0, 2).join('/')

// À appeler à chaque scan de colis : s'il était en attente de retour, il est accusé réceptionné, et sa tournée passe
// « revenue » si c'était le dernier (fonction SQL receptionner_retour). Sans effet pour les autres colis.
// Renvoie le nombre de colis réceptionnés, ou null en cas d'erreur (déjà signalée).
export async function receptionnerRetour(barcode) {
  const { data, error } = await supabase.rpc('receptionner_retour', { p_barcode: barcode })
  if (error) {
    console.error('receptionner_retour', error)
    toast.error(`Retour du colis ${barcode} non vérifié : ${error.message}`)
    return null
  }
  if (data.colis) toast.success(`Retour réceptionné : ${barcode}`)
  for (const t of data.tournees) toast.success(`Tournée ${t.code} du ${jourFr(t.date)} revenue ✔`)
  return data.colis
}
