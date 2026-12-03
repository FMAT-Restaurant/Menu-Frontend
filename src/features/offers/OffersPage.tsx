import { LoadingState } from "../../shared/LoadingState";
import { useLocalSaveReceipt } from "../../shared/localSaveReceipt";
import { ToastNotification, useNotification } from "../../shared/ToastNotification";
import { useTaskDialog } from "../../shared/useTaskDialog";
import { useCallback, useEffect, useRef, useState } from "react";
import { Link, useLocation, useParams, useSearchParams } from "react-router-dom";
import { analyzeIdempotentAttemptError } from "../../api/idempotencyResponse";
import { isGlobalAuthError } from "../../api/globalAuthErrors";
import type { EntryStatus, MenuEntryDetail, MenuOffer, MenuRepository, OfferStatus, OfferStatusDraft, Page } from "../../application/catalog";
import { invalidateCatalogEntries } from "../../application/catalogCache";
import { applyAttemptFailure, applyAttemptSendStart, canManualRetryAttempt, createSealedAttempt, isAttemptWindowExpired, markAttemptExpired, sealJsonPayload, type SealedOperationAttempt } from "../../application/operationAttempt";
import { useRetryEligibility } from "../../shared/useRetryEligibility";
import { Icon } from "../../shared/Icon";
import { usePermission } from "../../shared/permissions";
import { AccessDeniedPage } from "../../shared/AccessDeniedPage";
import { OfferCard } from "./OfferCard";
import "./styles.css";

const pageSize = 12;
const entryStatusLabel = { ACTIVE: "Activa", INACTIVE: "Inactiva", ARCHIVED: "Archivada" };

function selectedPage(value: string | null) {
  const number = Number(value);
  return Number.isSafeInteger(number) && number > 0 ? number : 1;
}

function returnPath(state: unknown) {
  if (!state || typeof state !== "object") return "/";
  let path = "/";
  if ("catalogReturnTo" in state && typeof state.catalogReturnTo === "string") {
    path = state.catalogReturnTo;
  } else if ("returnTo" in state && typeof state.returnTo === "string") {
    path = state.returnTo;
  }
  if (!path.startsWith("/") || path.startsWith("//")) return "/";
  try {
    const url = new URL(path, window.location.origin);
    return url.origin === window.location.origin ? `${url.pathname}${url.search}${url.hash}` : "/";
  } catch {
    return "/";
  }
}

type ErrorScope = "entry" | "offers" | "status" | "delete";

function httpStatus(error: unknown) {
  if (!error || typeof error !== "object" || !("response" in error)) return undefined;
  const response = error.response;
  if (!response || typeof response !== "object" || !("status" in response)) return undefined;
  return typeof response.status === "number" ? response.status : undefined;
}

function transportCode(error: unknown) {
  if (!error || typeof error !== "object" || !("code" in error)) return undefined;
  return typeof error.code === "string" ? error.code : undefined;
}

function failureMessage(error: unknown, scope: ErrorScope) {
  const status = httpStatus(error);
  const code = transportCode(error);
  if ((status === 401 || status === 403) && isGlobalAuthError(error)) return "";
  if (status === 401 || status === 403) return "No tienes acceso a esta operación. Verifica tu sesión y permisos.";
  if (status === 404) return scope === "entry" ? "La entrada solicitada ya no existe." : "La entrada u oferta solicitada ya no existe.";
  if (status === 409 || status === 412) return "Los datos cambiaron desde que se cargaron. Actualiza la lista antes de volver a intentarlo.";
  if (status === 422) return "El servidor rechazó los datos de la oferta. Revisa su estado y composición.";
  if (status === 429 || (status !== undefined && status >= 500)) return "El servicio está temporalmente indisponible. Inténtalo de nuevo en unos momentos.";
  if (code === "ECONNABORTED" || code === "ETIMEDOUT") return "La operación agotó el tiempo de espera. Actualiza los datos para confirmar su estado antes de volver a intentarlo.";
  if (code === "ERR_NETWORK") return "No se pudo conectar con el servicio. Comprueba tu conexión e inténtalo de nuevo.";
  if (scope === "entry") return "No se pudo consultar la entrada.";
  if (scope === "offers") return "No se pudieron cargar las ofertas.";
  if (scope === "status") return "No se pudo cambiar el estado de la oferta.";
  return "No se pudo eliminar la oferta.";
}

type Repository = Pick<MenuRepository, "getEntry" | "listOffers" | "getOffer" | "setOfferStatus" | "deleteInactiveOffer">;
type LoadError = "entry" | "offers" | null;

function statusNotice(status: OfferStatus, refreshFailed: boolean) {
  let action = "inactivada";
  if (status === "ACTIVE") action = "activada";
  if (refreshFailed) return `Oferta ${action}, pero no se pudo actualizar la lista.`;
  return `Oferta ${action}.`;
}

function deleteNotice(refreshFailed: boolean) {
  if (refreshFailed) return "Oferta eliminada, pero no se pudo actualizar la lista.";
  return "Oferta eliminada.";
}

function loadErrorForView(entryError: boolean, entry: MenuEntryDetail | null, offersError: boolean): LoadError {
  if (entryError && !entry) return "entry";
  if (offersError) return "offers";
  return null;
}

function errorMessageForLoad(error: LoadError, entryMessage: string, offersMessage: string) {
  if (error === "entry") return entryMessage;
  return `${offersMessage} La información anterior se conserva.`;
}

function retryLabelForLoad(error: LoadError) {
  if (error === "entry") return "entrada";
  return "ofertas";
}

function statusMutationFailure(
  error: unknown,
  analysis: ReturnType<typeof analyzeIdempotentAttemptError>,
  statusCode: number | undefined,
): { clearPending: boolean; message: string } {
  if (analysis.kind === "key_reused_conflict" || analysis.errorCode === "INVALID_IDEMPOTENCY_KEY") {
    return { clearPending: true, message: "El cambio de estado fue rechazado. Vuelve a solicitarlo para preparar un nuevo envío." };
  }
  if (analysis.kind === "in_progress_conflict") return { clearPending: false, message: analysis.message };
  if (analysis.kind === "precondition_conflict" || statusCode === 409 || statusCode === 412) {
    return { clearPending: true, message: "Los datos cambiaron desde que se cargaron. Actualiza la lista antes de volver a intentarlo." };
  }
  if (analysis.kind === "pre_commit_rejection" || statusCode === 422) {
    return { clearPending: true, message: analysis.message || "El servidor rechazó los datos de la oferta. Revisa su estado y composición." };
  }
  if (statusCode === 401 || statusCode === 403) {
    return { clearPending: true, message: "No tienes acceso a esta operación. Verifica tu sesión y permisos." };
  }
  if (statusCode === 404) return { clearPending: true, message: "La entrada u oferta solicitada ya no existe." };
  return { clearPending: false, message: failureMessage(error, "status") };
}

interface OffersFeedbackProps {
  loadError: LoadError;
  entryErrorMessage: string;
  offersErrorMessage: string;
  actionError: string;
  dialogOpen: boolean;
  hasPendingStatusMutation: boolean;
  retryStatusDisabled: boolean;
  onRetryEntry(): void;
  onRetryOffers(): void;
  onRetryStatus(): void;
}

function OffersFeedback({
  loadError,
  entryErrorMessage,
  offersErrorMessage,
  actionError,
  dialogOpen,
  hasPendingStatusMutation,
  retryStatusDisabled,
  onRetryEntry,
  onRetryOffers,
  onRetryStatus,
}: Readonly<OffersFeedbackProps>) {
  const message = errorMessageForLoad(loadError, entryErrorMessage, offersErrorMessage);
  const retryLabel = retryLabelForLoad(loadError);
  const onRetry = loadError === "entry" ? onRetryEntry : onRetryOffers;

  return <>
    {loadError && message && <div className="feedback feedback--error" role="alert">
      {message}
      <button type="button" onClick={onRetry}>Reintentar {retryLabel}</button>
    </div>}
    {!dialogOpen && actionError && <div className="feedback feedback--error" role="alert">
      {actionError}{" "}
      {hasPendingStatusMutation && <button type="button" disabled={retryStatusDisabled} onClick={onRetryStatus}>Reintentar cambio de estado</button>}
      <button type="button" onClick={onRetryOffers}>Actualizar datos</button>
    </div>}
  </>;
}

interface OffersCollectionProps {
  isGlobal: boolean;
  isEmpty: boolean;
  offers: MenuOffer[];
  entryStatus?: EntryStatus;
  entryAvailable?: boolean;
  updatingOffers: boolean;
  busy: boolean;
  offerPath: string;
  canWrite: boolean;
  canEditOffer: boolean;
  canChangeStatus: boolean;
  returnTo: string;
  catalogReturnTo: string;
  onStatusChange(offer: MenuOffer, status: OfferStatus): void;
  onDelete(offer: MenuOffer): void;
  onReload(): void;
}

function OffersCollection({ isGlobal, isEmpty, offers, entryStatus, entryAvailable, updatingOffers, busy, offerPath, canWrite, canEditOffer, canChangeStatus, returnTo, catalogReturnTo, onStatusChange, onDelete, onReload }: Readonly<OffersCollectionProps>) {
  if (isEmpty) {
    return <section className="empty-state offers-empty">
      <h2>No hay ofertas configuradas.</h2>
      <p>{isGlobal ? "Selecciona una entrada en el catálogo para crear la primera oferta." : canWrite ? "Crea la primera oferta para comenzar a configurar sus opciones y precios." : "Un administrador puede configurar ofertas para esta entrada."}</p>
      {isGlobal
        ? <Link className="button button--primary" to={catalogReturnTo}>Ir al catálogo de entradas</Link>
        : canWrite && <Link className="button button--primary" to={`${offerPath}/new`} state={{ returnTo, catalogReturnTo }}>Crear primera oferta</Link>}
    </section>;
  }

  if (offers.length === 0) {
    return <div className="feedback feedback--error" role="alert">La respuesta no contiene ofertas para la página solicitada. <button type="button" onClick={onReload}>Actualizar lista</button></div>;
  }

  return <section className={`offer-grid${updatingOffers ? " offer-grid--updating" : ""}`} aria-label={isGlobal ? "Ofertas del catálogo" : "Ofertas de la entrada"} aria-busy={updatingOffers}>
    {offers.map((offer) => <OfferCard key={offer.id} offer={offer} entryStatus={entryStatus} entryAvailable={entryAvailable} busy={busy} canWrite={canWrite} canEditOffer={canEditOffer} canChangeStatus={canChangeStatus} returnTo={returnTo} catalogReturnTo={catalogReturnTo} onStatusChange={onStatusChange} onDelete={onDelete} />)}
  </section>;
}

interface OffersPaginationProps {
  totalPages: number;
  isEmpty: boolean;
  page: number;
  displayedPage: number;
  offersLoading: boolean;
  busy: boolean;
  onPageChange(nextPage: number): void;
}

function OffersPagination({ totalPages, isEmpty, page, displayedPage, offersLoading, busy, onPageChange }: Readonly<OffersPaginationProps>) {
  if (totalPages <= 1 || isEmpty) return null;

  return <nav className="pagination" aria-label="Páginas de ofertas">
    <button className="button button--secondary" type="button" disabled={page <= 1 || offersLoading || busy} onClick={() => onPageChange(page - 1)}>Anterior</button>
    <span className="offers-page__page">Página {displayedPage} de {totalPages}</span>
    <button className="button button--secondary" type="button" disabled={page >= totalPages || offersLoading || busy} onClick={() => onPageChange(page + 1)}>Siguiente</button>
  </nav>;
}

interface OffersResultsProps extends OffersCollectionProps, OffersPaginationProps {
  initialLoading: boolean;
  result: Page<MenuOffer> | null;
  offersLoading: boolean;
  first: number;
  last: number;
}

function OffersResults({ initialLoading, result, offersLoading, first, last, ...collectionProps }: Readonly<OffersResultsProps>) {
  if (initialLoading) return <><output className="offers-page__count">Cargando ofertas…</output><LoadingState variant="offers" /></>;
  if (!result) return null;

  return <>
    {offersLoading && <output className="feedback" aria-live="polite">Actualizando ofertas…</output>}
    {!collectionProps.isEmpty && <output className="offers-page__count">Mostrando {first}–{last} de {result.meta.total} ofertas</output>}
    <OffersCollection {...collectionProps} />
    <OffersPagination totalPages={collectionProps.totalPages} isEmpty={collectionProps.isEmpty} page={collectionProps.page} displayedPage={collectionProps.displayedPage} offersLoading={offersLoading} busy={collectionProps.busy} onPageChange={collectionProps.onPageChange} />
  </>;
}

function OffersPageContent({ repository }: Readonly<{ repository: Repository }>) {
  const canWrite = usePermission("menu:offers:write");
  const canReplaceOfferImage = usePermission("menu:images:write");
  const canChangeStatus = usePermission("menu:offers:status");
  const { entryId } = useParams();
  const isGlobal = !entryId;
  const contextKey = entryId ?? "__global__";
  const location = useLocation();
  const saveMessage = useLocalSaveReceipt("offer", entryId);
  const [searchParams, setSearchParams] = useSearchParams();
  const page = selectedPage(searchParams.get("page"));
  const currentContext = `${contextKey}:${page}`;
  const currentContextRef = useRef(currentContext);
  currentContextRef.current = currentContext;
  const activeOperationId = useRef<string | null>(null);

  const [entry, setEntry] = useState<MenuEntryDetail | null>(null);
  const [entryDataId, setEntryDataId] = useState<string | null>(null);
  const [result, setResult] = useState<Page<MenuOffer> | null>(null);
  const [resultEntryId, setResultEntryId] = useState<string | null>(null);
  const [entryLoading, setEntryLoading] = useState(true);
  const [offersLoading, setOffersLoading] = useState(true);
  const [entryError, setEntryError] = useState(false);
  const [entryNotFound, setEntryNotFound] = useState(false);
  const [entryErrorMessage, setEntryErrorMessage] = useState("");
  const [entryErrorId, setEntryErrorId] = useState<string | null>(null);
  const [offersError, setOffersError] = useState(false);
  const [offersErrorMessage, setOffersErrorMessage] = useState("");
  const [offersErrorContext, setOffersErrorContext] = useState<string | null>(null);
  const [actionError, setActionError] = useState("");
  const { notification, notify, clear: clearNotification } = useNotification();
  const [pendingAction, setPendingAction] = useState("");

  useEffect(() => {
    if (saveMessage) notify(saveMessage);
  }, [saveMessage, notify]);
  const [entryRetry, setEntryRetry] = useState(0);
  const [offersRetry, setOffersRetry] = useState(0);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [updatingOffers, setUpdatingOffers] = useState(false);
  const [needsReconcile, setNeedsReconcile] = useState(false);
  const [offerToDelete, setOfferToDelete] = useState<MenuOffer | null>(null);

  const pendingStatusMutation = useRef<{
    offerId: string;
    draft: OfferStatusDraft;
    etag: string;
    idempotencyKey: string;
    attempt: SealedOperationAttempt;
  } | null>(null);
  const [statusAttempt, setStatusAttempt] = useState<SealedOperationAttempt | null>(null);
  const statusRetry = useRetryEligibility(statusAttempt);

  const dialogRef = useRef<HTMLDialogElement>(null);
  const cancelRef = useRef<HTMLButtonElement>(null);
  const deleteTriggerRef = useRef<HTMLElement | null>(null);
  const backTo = returnPath(location.state);
  const offerPath = `/entries/${encodeURIComponent(entryId ?? "")}/offers`;

  useEffect(() => {
    if (!entryId) {
      setEntry(null);
      setEntryDataId(null);
      setEntryError(false);
      setEntryLoading(false);
      return;
    }
    const controller = new AbortController();
    setEntryLoading(true);
    setEntryError(false);
    setEntryNotFound(false);
    repository.getEntry(entryId, controller.signal).then((loadedEntry) => {
      if (!controller.signal.aborted) {
        setEntry(loadedEntry);
        setEntryDataId(entryId);
        setEntryNotFound(false);
      }
    }).catch((error: unknown) => {
      if (!controller.signal.aborted) {
        if (httpStatus(error) === 404) {
          setEntryNotFound(true);
        }
        setEntryError(true);
        setEntryErrorMessage(failureMessage(error, "entry"));
        setEntryErrorId(entryId);
      }
    }).finally(() => {
      if (!controller.signal.aborted) setEntryLoading(false);
    });
    return () => controller.abort();
  }, [repository, entryId, entryRetry]);

  useEffect(() => {
    setActionError("");
    setBusyId(null);
    setUpdatingOffers(false);
    setPendingAction("");
    setOfferToDelete(null);
    setNeedsReconcile(false);
    setEntryNotFound(false);
    pendingStatusMutation.current = null;
    setStatusAttempt(null);
    activeOperationId.current = null;
  }, [entryId, page]);

  const reloadOffers = useCallback(async (signal: AbortSignal) => {
    const pendingAtRead = pendingStatusMutation.current;
    setOffersLoading(true);
    setOffersError(false);
    setOffersErrorMessage("");
    try {
      const offers = await repository.listOffers(entryId, page, pageSize, signal);
      if (signal.aborted) return;
      const lastPage = Math.max(1, offers.meta.totalPages);
      if (offers.meta.total === 0 && page !== 1) {
        const params = new URLSearchParams(searchParams);
        params.delete("page");
        setSearchParams(params, { replace: true });
        return;
      }
      if (offers.meta.total > 0 && page > lastPage) {
        const params = new URLSearchParams(searchParams);
        params.set("page", String(lastPage));
        setSearchParams(params, { replace: true });
        return;
      }
      setResult(offers);
      setResultEntryId(contextKey);
      if (pendingAtRead && pendingStatusMutation.current === pendingAtRead && isAttemptWindowExpired(pendingAtRead.attempt)) {
        pendingStatusMutation.current = null;
        setStatusAttempt(null);
        setActionError("");
        invalidateCatalogEntries(repository);
      }
    } catch (error: unknown) {
      if (!signal.aborted) {
        setOffersError(true);
        setOffersErrorMessage(failureMessage(error, "offers"));
        setOffersErrorContext(currentContext);
      }
    } finally {
      if (!signal.aborted) setOffersLoading(false);
    }
  }, [contextKey, currentContext, entryId, page, repository, searchParams, setSearchParams]);

  useEffect(() => {
    const controller = new AbortController();
    void reloadOffers(controller.signal);
    return () => controller.abort();
  }, [reloadOffers, offersRetry]);

  useTaskDialog(dialogRef, Boolean(offerToDelete), cancelRef);

  useEffect(() => {
    if (!offerToDelete) return;
    return () => {
      if (!document.contains(deleteTriggerRef.current)) {
        document.querySelector<HTMLElement>(".offers-page h1")?.focus();
      } else {
        deleteTriggerRef.current?.focus();
      }
    };
  }, [offerToDelete]);

  function closeDeleteDialog() {
    if (busyId === offerToDelete?.id) return;
    setOfferToDelete(null);
    setNeedsReconcile(false);
  }

  async function reconcileOffers(
    signal?: AbortSignal,
    expectedContext = currentContextRef.current,
    opId = activeOperationId.current,
  ): Promise<"updated" | "navigating" | "failed" | "stale"> {
    setUpdatingOffers(true);
    try {
      const offers = await repository.listOffers(entryId, page, pageSize, signal);
      if (signal?.aborted || currentContextRef.current !== expectedContext || (opId !== null && activeOperationId.current !== opId)) {
        return "stale";
      }
      const lastPage = Math.max(1, offers.meta.totalPages);
      if (offers.meta.total === 0 && page !== 1) {
        const params = new URLSearchParams(searchParams);
        params.delete("page");
        setSearchParams(params, { replace: true });
        return "navigating";
      } else if (offers.meta.total > 0 && page > lastPage) {
        const params = new URLSearchParams(searchParams);
        params.set("page", String(lastPage));
        setSearchParams(params, { replace: true });
        return "navigating";
      } else {
        setResult(offers);
        setResultEntryId(contextKey);
        setOffersError(false);
        setOffersErrorMessage("");
        return "updated";
      }
    } catch (error: unknown) {
      if (signal?.aborted || currentContextRef.current !== expectedContext || (opId !== null && activeOperationId.current !== opId)) {
        return "stale";
      }
      setOffersError(true);
      setOffersErrorMessage(failureMessage(error, "offers"));
      setOffersErrorContext(expectedContext);
      return "failed";
    } finally {
      if (!signal?.aborted && currentContextRef.current === expectedContext && (opId === null || activeOperationId.current === opId)) {
        setUpdatingOffers(false);
        setBusyId(null);
      }
    }
  }

  async function reconcileFromDialog() {
    if (busyId) return;
    const expectedContext = currentContextRef.current;
    const opId = crypto.randomUUID();
    activeOperationId.current = opId;
    setBusyId(offerToDelete?.id ?? "reconcile");
    setUpdatingOffers(true);
    setPendingAction("Actualizando lista…");
    try {
      const offers = await repository.listOffers(entryId, page, pageSize);
      if (!isCurrentOperation(expectedContext, opId)) return;
      const stillPresent = offers.data.some((item) => item.id === offerToDelete?.id);
      if (!stillPresent) {
        setResult(offers);
        setResultEntryId(contextKey);
        deleteTriggerRef.current = null;
        setOfferToDelete(null);
        setNeedsReconcile(false);
        setActionError("");
        invalidateCatalogEntries(repository);
        notify(deleteNotice(false));
      } else {
        setResult(offers);
        setResultEntryId(contextKey);
        const updatedOffer = offers.data.find((item) => item.id === offerToDelete?.id);
        if (updatedOffer) setOfferToDelete(updatedOffer);
        setNeedsReconcile(false);
        setActionError("");
      }
    } catch (error: unknown) {
      if (!isCurrentOperation(expectedContext, opId)) return;
      setActionError(failureMessage(error, "offers"));
      setNeedsReconcile(true);
    } finally {
      if (currentContextRef.current === expectedContext && activeOperationId.current === opId) {
        setBusyId(null);
        setUpdatingOffers(false);
        setPendingAction("");
        activeOperationId.current = null;
      }
    }
  }

  function isCurrentOperation(expectedContext: string, opId: string): boolean {
    return currentContextRef.current === expectedContext && activeOperationId.current === opId;
  }

  function canRequestStatusChange(): boolean {
    if (busyId || isCardActionBlocked) return false;
    const pending = pendingStatusMutation.current;
    if (!pending || canManualRetryAttempt(pending.attempt).allowed) return true;
    if (isAttemptWindowExpired(pending.attempt)) {
      setStatusAttempt(markAttemptExpired(pending.attempt));
      setActionError("La ventana de recuperación de 24 horas expiró. Actualiza los datos para reconciliar la oferta antes de otro cambio de estado.");
    }
    return false;
  }

  async function prepareStatusMutation(
    offer: MenuOffer,
    status: OfferStatus,
    expectedContext: string,
    opId: string,
  ) {
    const current = pendingStatusMutation.current;
    if (current?.offerId === offer.id && current.draft.status === status) return current;
    const versioned = await repository.getOffer(offer.id);
    if (!isCurrentOperation(expectedContext, opId)) return null;
    if (!versioned.etag) {
      throw new Error("No pudimos comprobar la versión de la oferta. Actualiza la lista antes de volver a intentarlo.");
    }
    const draft = { status };
    const idempotencyKey = crypto.randomUUID();
    const mutation = {
      offerId: offer.id,
      draft,
      etag: versioned.etag,
      idempotencyKey,
      attempt: createSealedAttempt({
        operationKind: "offer.patch",
        method: "PATCH",
        endpointPath: `/menu/offers/${offer.id}`,
        idempotencyKey,
        payload: sealJsonPayload(draft, versioned.etag),
      }),
    };
    pendingStatusMutation.current = mutation;
    return mutation;
  }

  async function sendStatusMutation(
    mutation: NonNullable<typeof pendingStatusMutation.current>,
    onStarted: (attempt: SealedOperationAttempt) => void,
  ) {
    const sentAttempt = applyAttemptSendStart(mutation.attempt);
    pendingStatusMutation.current = { ...mutation, attempt: sentAttempt };
    setStatusAttempt(sentAttempt);
    onStarted(sentAttempt);
    await repository.setOfferStatus(mutation.offerId, mutation.draft, mutation.etag, mutation.idempotencyKey);
    return sentAttempt;
  }

  function recordStatusMutationFailure(error: unknown, sentAttempt: SealedOperationAttempt | null) {
    const statusCode = httpStatus(error);
    const analysis = analyzeIdempotentAttemptError(error, "offer.patch");
    const pending = pendingStatusMutation.current;
    if (sentAttempt && pending?.idempotencyKey === sentAttempt.idempotencyKey) {
      const failedAttempt = applyAttemptFailure(sentAttempt, analysis);
      pendingStatusMutation.current = { ...pending, attempt: failedAttempt };
      setStatusAttempt(failedAttempt);
    }
    const failure = statusMutationFailure(error, analysis, statusCode);
    if (failure.clearPending) pendingStatusMutation.current = null;
    setActionError(failure.message);
  }

  async function changeStatus(offer: MenuOffer, status: OfferStatus) {
    if (!canRequestStatusChange()) return;
    const expectedContext = currentContextRef.current;
    const opId = crypto.randomUUID();
    activeOperationId.current = opId;
    setBusyId(offer.id);
    setUpdatingOffers(true);
    setActionError("");
    clearNotification();
    setPendingAction("Actualizando estado de la oferta…");
    let sentAttempt: SealedOperationAttempt | null = null;
    try {
      const mutation = await prepareStatusMutation(offer, status, expectedContext, opId);
      if (!mutation) return;
      sentAttempt = await sendStatusMutation(mutation, (attempt) => {
        sentAttempt = attempt;
      });
      if (!isCurrentOperation(expectedContext, opId)) return;
      pendingStatusMutation.current = null;
      setStatusAttempt(null);

      const updated = await reconcileOffers(new AbortController().signal, expectedContext, opId);
      if (currentContextRef.current !== expectedContext || activeOperationId.current !== opId) return;
      if (updated === "stale") return;
      invalidateCatalogEntries(repository);
      notify(statusNotice(status, updated === "failed"));
    } catch (error: unknown) {
      if (!isCurrentOperation(expectedContext, opId)) return;
      recordStatusMutationFailure(error, sentAttempt);
    } finally {
      if (isCurrentOperation(expectedContext, opId)) {
        setBusyId(null);
        setUpdatingOffers(false);
        setPendingAction("");
        activeOperationId.current = null;
      }
    }
  }

  async function confirmDelete() {
    if (!offerToDelete || busyId) return;
    const expectedContext = currentContextRef.current;
    const opId = crypto.randomUUID();
    activeOperationId.current = opId;
    setBusyId(offerToDelete.id);
    setUpdatingOffers(true);
    setActionError("");
    clearNotification();
    setPendingAction("Eliminando oferta…");
    try {
      await repository.deleteInactiveOffer(offerToDelete.id);
      if (currentContextRef.current !== expectedContext || activeOperationId.current !== opId) return;
      setPendingAction("Actualizando lista…");
      const controller = new AbortController();
      const updated = await reconcileOffers(controller.signal, expectedContext, opId);
      if (currentContextRef.current !== expectedContext || activeOperationId.current !== opId) return;
      if (updated === "stale") return;
      deleteTriggerRef.current = null;
      setOfferToDelete(null);
      setNeedsReconcile(false);
      pendingStatusMutation.current = null;
      invalidateCatalogEntries(repository);
      notify(deleteNotice(updated === "failed"));
      setPendingAction("");
    } catch (error: unknown) {
      if (currentContextRef.current !== expectedContext || activeOperationId.current !== opId) return;
      const statusHttp = httpStatus(error);
      const code = transportCode(error);
      const isUncertainOrConflict =
        code === "ECONNABORTED" ||
        code === "ETIMEDOUT" ||
        code === "ERR_NETWORK" ||
        statusHttp === 409 ||
        statusHttp === 412 ||
        (statusHttp !== undefined && statusHttp >= 500);

      if (isUncertainOrConflict) {
        setNeedsReconcile(true);
      }
      setActionError(failureMessage(error, "delete"));
      setPendingAction("");
    } finally {
      if (currentContextRef.current === expectedContext && activeOperationId.current === opId) {
        setBusyId(null);
        setUpdatingOffers(false);
        setPendingAction("");
        activeOperationId.current = null;
      }
    }
  }

  function goToPage(next: number) {
    clearNotification();
    const params = new URLSearchParams(searchParams);
    if (next <= 1) params.delete("page");
    else params.set("page", String(next));
    setSearchParams(params);
  }

  function retryPendingStatus() {
    const mutation = pendingStatusMutation.current;
    if (!mutation || !visibleResult) return;
    const offer = visibleResult.data.find((item) => item.id === mutation.offerId);
    if (offer) {
      void changeStatus(offer, mutation.draft.status);
    }
  }

  const visibleEntry = !isGlobal && entryDataId === entryId ? entry : null;
  const visibleResult = resultEntryId === contextKey ? result : null;
  const offers = visibleResult?.data ?? [];
  const displayedPage = visibleResult?.meta.page ?? page;
  const totalPages = visibleResult?.meta.totalPages ?? 0;
  const first = offers.length ? (displayedPage - 1) * pageSize + 1 : 0;
  const last = first ? first + offers.length - 1 : 0;
  const initialLoading = (!isGlobal && entryLoading && !visibleEntry) || (offersLoading && !visibleResult);
  const currentEntryError = !isGlobal && entryError && entryErrorId === entryId;
  const isEntryNotFound = currentEntryError && entryNotFound;
  const currentOffersError = offersError && offersErrorContext === currentContext;
  const loadError = isEntryNotFound ? null : loadErrorForView(currentEntryError, visibleEntry, currentOffersError);
  const isEmpty = !initialLoading && !loadError && !isEntryNotFound && visibleResult?.meta.total === 0;

  const isCardActionBlocked =
    Boolean(busyId) ||
    offersLoading ||
    entryLoading ||
    updatingOffers ||
    Boolean(loadError) ||
    displayedPage !== page;

  return (
    <div className="app-shell">
      <main className="menu-page offers-page" aria-busy={entryLoading || offersLoading || updatingOffers}>
        <header className="task-header offers-header">
          <Link className="back-link" to={backTo}>
            <Icon name="arrow-left" /> {isEntryNotFound ? "Volver al catálogo" : "Volver a entradas"}
          </Link>
          <div className="task-header__row">
            <div className="task-header__content">
              <p className="eyebrow">{isEntryNotFound ? "Entradas" : "Ofertas"}</p>
              <h1 data-route-heading tabIndex={-1}>
                {isEntryNotFound ? "Entrada no encontrada" : isGlobal ? "Ofertas del catálogo" : `Ofertas de ${visibleEntry?.brandName ?? "la entrada"}`}
              </h1>
              <p className="task-header__intro">
                {isEntryNotFound
                  ? "No pudimos abrir la entrada cuyas ofertas intentas consultar."
                  : isGlobal
                    ? "Listado administrativo global de ofertas del menú y acceso a su edición."
                    : "Presentaciones vendibles de la misma identidad comercial."}
              </p>
            </div>
            {canWrite && !isGlobal && !isEntryNotFound && !isEmpty && (
              <Link
                className="button button--primary offers-header__action"
                to={`${offerPath}/new`}
                state={{ returnTo: location.pathname + location.search, catalogReturnTo: backTo }}
              >
                Nueva oferta
              </Link>
            )}
          </div>
        </header>
        {isEntryNotFound ? (
          <section className="entry-missing" role="alert" aria-label="Entrada no encontrada">
            <span className="entry-missing__icon"><Icon name="image" /></span>
            <p>La entrada solicitada ya no existe.</p>
            <p>Puede haber sido eliminada. Regresa al catálogo para consultar las entradas disponibles.</p>
          </section>
        ) : (
          <>
            {visibleEntry && (
              <p className="offers-page__context">
                Estado administrativo de la entrada: <strong>{entryStatusLabel[visibleEntry.status]}</strong>.
                {visibleEntry.isAvailable !== undefined && <> Disponibilidad: <strong>{visibleEntry.isAvailable ? "Disponible" : "No disponible"}</strong>.</>}{" "}
                Una oferta activa solo se publica si la entrada está activa y cumple las reglas de publicación.
              </p>
            )}
            <ToastNotification notification={notification} onDismiss={clearNotification} />
            <OffersFeedback
              loadError={loadError}
              entryErrorMessage={entryErrorMessage}
              offersErrorMessage={offersErrorMessage}
              actionError={actionError}
              dialogOpen={Boolean(offerToDelete)}
              hasPendingStatusMutation={Boolean(pendingStatusMutation.current)}
              retryStatusDisabled={Boolean(busyId) || statusRetry?.allowed === false}
              onRetryEntry={() => setEntryRetry((current) => current + 1)}
              onRetryOffers={() => setOffersRetry((current) => current + 1)}
              onRetryStatus={retryPendingStatus}
            />
            <OffersResults
              isGlobal={isGlobal}
              initialLoading={initialLoading}
              result={visibleResult}
              offersLoading={offersLoading}
              first={first}
              last={last}
              isEmpty={isEmpty}
              offers={offers}
              entryStatus={visibleEntry?.status}
              entryAvailable={visibleEntry?.isAvailable}
              updatingOffers={updatingOffers}
              busy={isCardActionBlocked}
              offerPath={offerPath}
              canWrite={canWrite}
              canEditOffer={canWrite || canReplaceOfferImage}
              canChangeStatus={canChangeStatus}
              returnTo={location.pathname + location.search}
              catalogReturnTo={backTo}
              onStatusChange={changeStatus}
              onDelete={(selected) => {
                clearNotification();
                deleteTriggerRef.current = document.activeElement as HTMLElement;
                setOfferToDelete(selected);
                setNeedsReconcile(false);
              }}
              onReload={() => setOffersRetry((current) => current + 1)}
              totalPages={totalPages}
              page={page}
              displayedPage={displayedPage}
              onPageChange={goToPage}
            />
          </>
        )}
        {offerToDelete && <div className="dialog-backdrop">
          <dialog
            ref={dialogRef}
            className="confirm-dialog menu-task-dialog"
            aria-modal="true"
            aria-labelledby="offer-delete-title"
            aria-describedby="offer-delete-description"
            onCancel={(event) => {
              event.preventDefault();
              closeDeleteDialog();
            }}
            onKeyDown={(event) => {
              if (event.key === "Escape") {
                event.preventDefault();
                closeDeleteDialog();
              }
            }}
          >
            <h2 id="offer-delete-title">Eliminar oferta inactiva</h2>
            <p id="offer-delete-description">¿Eliminar definitivamente la presentación “{offerToDelete.presentationTag}” de {offerToDelete.entryName}?</p>
            {pendingAction && <output className="feedback" aria-live="polite">{pendingAction}</output>}
            {actionError && (
              <div className="feedback feedback--error dialog-feedback" role="alert">
                {actionError}{" "}
                {needsReconcile && (
                  <button type="button" onClick={() => { void reconcileFromDialog(); }}>
                    Actualizar lista
                  </button>
                )}
              </div>
            )}
            <div className="confirm-dialog__actions">
              <button
                ref={cancelRef}
                className="button button--secondary"
                type="button"
                disabled={busyId === offerToDelete.id}
                onClick={closeDeleteDialog}
              >
                Cancelar
              </button>
              <button
                className="button button--danger"
                type="button"
                disabled={busyId === offerToDelete.id || needsReconcile}
                onClick={() => { void confirmDelete(); }}
              >
                Eliminar oferta
              </button>
            </div>
          </dialog>
        </div>}
      </main>
    </div>
  );
}


export function OffersPage({ repository }: Readonly<{ repository: Repository }>) {
  const canRead = usePermission("menu:offers:read");
  return canRead ? <OffersPageContent repository={repository} /> : <AccessDeniedPage />;
}
