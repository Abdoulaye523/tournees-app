import { useRef } from 'react'

// Distingue une douchette d'une frappe au clavier : une douchette écrit tout le code d'un trait
// (moins de 50 ms par caractère en moyenne). Un collage n'est pas un scan.
// À appeler à chaque onChange avec la valeur précédente ; renvoie true si le champ vient d'un scan.
export default function useRafale() {
  const debut = useRef(0)
  return (avant, e) => {
    const v = e.target.value
    const now = Date.now()
    if (!avant || !v) debut.current = now
    if (e.nativeEvent?.inputType === 'insertFromPaste') debut.current = 0
    return v.length > 0 && now - debut.current < 50 * v.length
  }
}
