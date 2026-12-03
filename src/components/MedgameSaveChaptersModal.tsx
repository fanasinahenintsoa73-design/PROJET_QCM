import { CheckCircle2 } from 'lucide-react'
import { Modal } from '@/components/ui/Modal'
import { buttonClasses } from '@/components/ui/Button'

/**
 * Confirmation minimale avant de valider les chapitres d'une UE dans MEDGAME.
 * En confirmant, les chapitres sont enregistrés ; l'étudiant peut ensuite
 * cliquer sur « Commencer » pour ouvrir sa carte de niveaux.
 */
export function MedgameSaveChaptersModal({
  open,
  onClose,
  onConfirmed,
  chapterCount,
  starting,
  error,
  saved,
  onGoToGame,
}: {
  open: boolean
  onClose: () => void
  onConfirmed: () => void
  chapterCount: number
  starting: boolean
  error: string
  saved: boolean
  onGoToGame: () => void
}) {
  if (saved) {
    return (
      <Modal open={open} onClose={onClose}>
        <div className="p-6">
          <CheckCircle2 size={30} className="text-success" />
          <p className="mt-3 text-[10px] font-semibold uppercase tracking-[0.16em] text-accent">
            MEDGAME
          </p>
          <h2 className="mt-2 font-display text-[1.45rem] leading-tight text-ink">
            Chapitres validés.
          </h2>

          <div className="mt-6 flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
            <button
              type="button"
              onClick={onClose}
              className={buttonClasses('secondary', 'md')}
            >
              Fermer
            </button>
            <button
              type="button"
              onClick={onGoToGame}
              className={buttonClasses('primary', 'md')}
            >
              Commencer
            </button>
          </div>
        </div>
      </Modal>
    )
  }

  return (
    <Modal open={open} onClose={onClose}>
      <div className="p-6">
        <p className="text-[10px] font-semibold uppercase tracking-[0.16em] text-accent">
          MEDGAME
        </p>
        <h2 className="mt-2 font-display text-[1.45rem] leading-tight text-ink">
          Confirmer la sélection ?
        </h2>
        <p className="mt-2 text-[13px] leading-relaxed text-mute">
          {chapterCount} chapitre{chapterCount > 1 ? 's' : ''} sélectionné
          {chapterCount > 1 ? 's' : ''}.
        </p>

        {error ? (
          <p className="mt-4 rounded-xl border border-sale/25 bg-sale/5 px-4 py-3 text-[12px] text-sale">
            {error}
          </p>
        ) : null}

        <div className="mt-6 flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
          <button
            type="button"
            onClick={onClose}
            disabled={starting}
            className={buttonClasses('secondary', 'md', starting ? 'opacity-60' : '')}
          >
            Annuler
          </button>
          <button
            type="button"
            onClick={onConfirmed}
            disabled={starting}
            className={buttonClasses('primary', 'md', starting ? 'opacity-60' : '')}
          >
            {starting ? 'Validation…' : 'Confirmer'}
          </button>
        </div>
      </div>
    </Modal>
  )
}
