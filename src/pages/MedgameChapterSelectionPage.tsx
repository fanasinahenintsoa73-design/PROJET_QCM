import { useEffect, useMemo, useState } from 'react'
import { Link, useNavigate, useParams } from 'react-router-dom'
import { ArrowLeft, ArrowRight } from 'lucide-react'
import { api } from '@/lib/api'
import { useAuth } from '@/lib/auth'
import { useMedgameKeepAlive } from '@/lib/useMedgameKeepAlive'
import { getUsableQuestions } from '@/lib/db'
import { medgameBankSize } from '@/lib/medgame'
import { chaptersForTheme, PACE_THEMES } from '@/lib/themes'
import { findChapterSubjects } from '@/lib/subjects'
import { ChapterList } from '@/components/ChapterList'
import { Button } from '@/components/ui/Button'
import { MedgameSaveChaptersModal } from '@/components/MedgameSaveChaptersModal'
import { usePageTitle } from '@/components/Layouts'

/**
 * Choix des chapitres d'un parcours MEDGAME. On coche des chapitres dans une
 * UE, on valide, puis on commence depuis la carte des niveaux. Ici les
 * questions sont mélangées par blocs de 5.
 */
export default function MedgameChapterSelectionPage() {
  const { ueId = '' } = useParams()
  const navigate = useNavigate()
  const { db } = useAuth()
  const [selected, setSelected] = useState<Set<string>>(() => new Set())
  const [starting, setStarting] = useState(false)
  const [error, setError] = useState('')
  const [confirmOpen, setConfirmOpen] = useState(false)
  const [saved, setSaved] = useState(false)
  const [runInProgress, setRunInProgress] = useState(false)
  const [activeRunId, setActiveRunId] = useState<string | null>(null)
  useMedgameKeepAlive(activeRunId)

  const theme = PACE_THEMES.find((candidate) => candidate.id === ueId)
  usePageTitle(`${theme?.title ?? 'UE'} — MEDGAME — MEDQCM mada`)

  const chapters = useMemo(() => {
    if (!theme) return []
    return chaptersForTheme(theme.id).map((chapter) => {
      const subjects = findChapterSubjects(chapter.id, db.subjects)
      const questionCount = subjects.reduce(
        (total, subject) =>
          total +
          (db.questions.length > 0
            ? getUsableQuestions(subject.id, db).length
            : subject.questionCount),
        0,
      )
      return { ...chapter, subjects, questionCount }
    })
  }, [db.questions, db.subjects, theme])

  // La planche déjà ouverte dans cette UE est proposée présélectionnée.
  useEffect(() => {
    let cancelled = false
    void api
      .getMedgameOverview()
      .then((overview) => {
        if (cancelled) return
        // Tant que l'étudiant reste dans MEDGAME, ses parties restent vivantes.
        const active = overview.boards.find((item) => item.run?.status === 'in_progress')
        setActiveRunId(active?.run?.id ?? null)
        const board = overview.boards.find((item) => item.progress.ueId === ueId)
        if (!board) return
        setRunInProgress(board.run?.status === 'in_progress')
        const ids = board.progress.chapterIds.filter((id) =>
          chaptersForTheme(ueId).some((chapter) => chapter.id === id),
        )
        if (ids.length > 0) setSelected(new Set(ids))
      })
      .catch(() => undefined)
    return () => {
      cancelled = true
    }
  }, [ueId])

  // Les questions disponibles : les énoncés répétés d'un chapitre à l'autre ne
  // comptent qu'une fois, comme dans la banque réellement tirée.
  const localBankSize = useMemo(
    () => (selected.size > 0 ? medgameBankSize(db, [...selected]) : 0),
    [db, selected],
  )
  // En production, les questions ne sont pas lisibles par l'étudiant : le
  // décompte revient du serveur, avec l'estimation locale en repli.
  const [serverBankSize, setServerBankSize] = useState<number | null>(null)
  const bankSize = serverBankSize ?? localBankSize

  useEffect(() => {
    if (selected.size === 0) {
      setServerBankSize(null)
      return
    }
    let cancelled = false
    void api
      .getMedgameBankSize([...selected])
      .then((size) => {
        if (cancelled) return
        setServerBankSize(size)
      })
      .catch(() => {
        if (!cancelled) setServerBankSize(null)
      })
    return () => {
      cancelled = true
    }
  }, [selected])

  const allSelected = chapters.length > 0 && selected.size === chapters.length
  const canLaunch = selected.size > 0 && bankSize > 0 && !runInProgress

  function toggle(chapterId: string) {
    setSelected((current) => {
      const next = new Set(current)
      if (next.has(chapterId)) next.delete(chapterId)
      else next.add(chapterId)
      return next
    })
  }

  function toggleAll() {
    const available = chapters.filter((chapter) => chapter.questionCount > 0)
    setSelected(allSelected ? new Set() : new Set(available.map((chapter) => chapter.id)))
  }

  async function save() {
    if (!theme || !canLaunch || starting) return
    setStarting(true)
    setError('')
    try {
      // On enregistre la sélection sans créer de run : le niveau ne démarre
      // que lorsque l'étudiant clique sur « Jouer le niveau suivant ».
      await api.createMedgameProgress(theme.id, [...selected])
      setSaved(true)
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : 'Les chapitres n’ont pas pu être enregistrés. Réessaie.',
      )
    } finally {
      setStarting(false)
    }
  }

  if (!theme) {
    return (
      <div className="mx-auto max-w-content px-5 py-16 sm:px-8 lg:px-10">
        <p className="text-[11px] uppercase tracking-[0.14em] text-mute">UE introuvable</p>
        <h1 className="mt-3 font-display text-[2.4rem] leading-none text-ink">
          Cette UE n’existe pas.
        </h1>
        <Link
          to="/app/medgame"
          className="mt-6 inline-flex items-center gap-2 text-[13px] font-medium text-accent"
        >
          <ArrowLeft size={15} /> Retour à MEDGAME
        </Link>
      </div>
    )
  }

  return (
    <div className="bg-canvas">
      <section className="border-b border-line">
        <div className="mx-auto max-w-content px-5 py-10 sm:px-8 sm:py-12 lg:px-10">
          <Link
            to="/app/medgame"
            className="inline-flex items-center gap-2 text-[12px] font-medium text-mute transition hover:text-accent"
          >
            <ArrowLeft size={14} /> MEDGAME
          </Link>
          <div className="mt-6 flex flex-wrap items-end justify-between gap-5">
            <div>
              <p className="text-[11px] uppercase tracking-[0.14em] text-mute">
                Choisir le chapitre
              </p>
              <h1 className="mt-2 font-display text-[clamp(2rem,4vw,3rem)] leading-[1.05] tracking-[-0.03em] text-ink">
                {theme.title}
              </h1>
            </div>
          </div>
        </div>
      </section>

      <section className="mx-auto max-w-content px-5 py-8 sm:px-8 sm:py-10 lg:px-10">
        {error ? (
          <div className="mb-6 rounded-xl border border-sale/25 bg-sale/5 px-4 py-3 text-[13px] text-sale">
            {error}
          </div>
        ) : null}

        {runInProgress ? (
          <p className="mb-4 text-[12px] text-mute">
            Une partie est déjà en cours dans cette UE.
          </p>
        ) : null}

        {chapters.length === 0 ? (
          <div className="rounded-2xl border border-dashed border-line bg-surface p-8">
            <p className="font-display text-[1.5rem] text-ink">Les chapitres arrivent bientôt.</p>
            <p className="mt-2 max-w-xl text-[13px] leading-relaxed text-mute">
              Cette UE est bien disponible, mais le docteur n’a pas encore publié ses chapitres.
              Revenez plus tard pour lancer un parcours.
            </p>
            <Link
              to="/app/medgame"
              className="mt-5 inline-flex items-center gap-2 text-[13px] font-medium text-accent"
            >
              Retour à MEDGAME <ArrowRight size={14} />
            </Link>
          </div>
        ) : (
          <div className="space-y-5">
            <ChapterList
              entries={chapters.map((chapter) => ({
                id: chapter.id,
                title: chapter.title,
                disabled: chapter.questionCount === 0,
                badge: selected.has(chapter.id)
                  ? { label: 'Choisi', tone: 'accent' }
                  : null,
              }))}
              selectedIds={selected}
              onToggle={toggle}
              onToggleAll={toggleAll}
              toggleAllLabel={allSelected ? 'Tout décocher' : 'Tout sélectionner'}
            />

            <div className="flex justify-end">
              <Button
                type="button"
                size="lg"
                className="w-full justify-center sm:w-auto sm:min-w-[180px]"
                disabled={!canLaunch || starting}
                onClick={() => {
                  setSaved(false)
                  setError('')
                  setConfirmOpen(true)
                }}
              >
                {starting ? 'Validation…' : 'Valider'}{' '}
                <ArrowRight size={16} />
              </Button>
            </div>
          </div>
        )}
      </section>

      <MedgameSaveChaptersModal
        open={confirmOpen}
        onClose={() => (starting ? undefined : setConfirmOpen(false))}
        onConfirmed={() => void save()}
        chapterCount={selected.size}
        starting={starting}
        error={error}
        saved={saved}
        onGoToGame={() => {
          setConfirmOpen(false)
          navigate('/app/medgame/parcours')
        }}
      />
    </div>
  )
}
