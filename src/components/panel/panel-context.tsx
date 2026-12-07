import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from "react";
import { toast } from "sonner";
import { api } from "@/api/client";
import { friendlyError } from "@/services/errors";
import type {
  DoctorProfile,
  PanelAnalytics,
  PanelClinic,
  PanelOverview,
  PanelPatientRow,
  PanelTab,
} from "./types";

function currentMonthKey(): string {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
}

type PanelContextValue = {
  tab: PanelTab;
  setTab: (tab: PanelTab) => void;
  profile: DoctorProfile | null;
  setProfile: (profile: DoctorProfile) => void;
  clinics: PanelClinic[];
  overview: PanelOverview | null;
  patients: PanelPatientRow[];
  loading: boolean;
  error: string;
  reloadOverview: () => Promise<void>;
  reloadClinics: () => Promise<void>;
  reloadPatients: () => Promise<void>;
  reloadProfile: () => Promise<void>;
  reloadAll: () => Promise<void>;
  selectedPatientId: string | null;
  selectedAppointmentId: string | null;
  openConsultation: (patientId?: string, appointmentId?: string) => void;
  analyticsMonth: string;
  setAnalyticsMonth: (month: string) => void;
  analytics: PanelAnalytics | null;
  analyticsLoading: boolean;
  reloadAnalytics: () => Promise<void>;
  reportError: (error: unknown, fallback?: string) => void;
};

const PanelContext = createContext<PanelContextValue | null>(null);

export function usePanel(): PanelContextValue {
  const ctx = useContext(PanelContext);
  if (!ctx) throw new Error("usePanel must be used inside PanelProvider");
  return ctx;
}

export function PanelProvider({ children }: { children: ReactNode }) {
  const [tab, setTab] = useState<PanelTab>("home");
  const [profile, setProfile] = useState<DoctorProfile | null>(null);
  const [clinics, setClinics] = useState<PanelClinic[]>([]);
  const [overview, setOverview] = useState<PanelOverview | null>(null);
  const [patients, setPatients] = useState<PanelPatientRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [selectedPatientId, setSelectedPatientId] = useState<string | null>(null);
  const [selectedAppointmentId, setSelectedAppointmentId] = useState<string | null>(null);
  const [analyticsMonth, setAnalyticsMonth] = useState(currentMonthKey());
  const [analytics, setAnalytics] = useState<PanelAnalytics | null>(null);
  const [analyticsLoading, setAnalyticsLoading] = useState(false);

  const reloadProfile = useCallback(async () => {
    setProfile(await api<DoctorProfile>("/panel/profile"));
  }, []);
  const reloadOverview = useCallback(async () => {
    setOverview(await api<PanelOverview>("/panel/overview"));
  }, []);
  const reloadClinics = useCallback(async () => {
    setClinics(await api<PanelClinic[]>("/panel/clinics"));
  }, []);
  const reloadPatients = useCallback(async () => {
    setPatients(await api<PanelPatientRow[]>("/panel/patients"));
  }, []);

  const reportError = useCallback((err: unknown, fallback = "Something went wrong.") => {
    const message = friendlyError(err);
    toast.error(message === "Something went wrong. Please try again." ? fallback : message);
  }, []);

  const reloadAll = useCallback(async () => {
    try {
      await Promise.all([reloadProfile(), reloadOverview(), reloadClinics(), reloadPatients()]);
      setError("");
    } catch (err) {
      setError(friendlyError(err));
    } finally {
      setLoading(false);
    }
  }, [reloadProfile, reloadOverview, reloadClinics, reloadPatients]);

  useEffect(() => {
    void reloadAll();
  }, [reloadAll]);

  const reloadAnalytics = useCallback(async () => {
    setAnalyticsLoading(true);
    try {
      setAnalytics(await api<PanelAnalytics>(`/panel/analytics?month=${analyticsMonth}`));
    } catch (err) {
      reportError(err, "Unable to load analytics.");
    } finally {
      setAnalyticsLoading(false);
    }
  }, [analyticsMonth, reportError]);

  useEffect(() => {
    if (tab === "analytics") void reloadAnalytics();
  }, [tab, reloadAnalytics]);

  const openConsultation = useCallback((patientId?: string, appointmentId?: string) => {
    setSelectedPatientId(patientId ?? null);
    setSelectedAppointmentId(appointmentId ?? null);
    setTab("patients");
  }, []);

  const value = useMemo<PanelContextValue>(
    () => ({
      tab,
      setTab,
      profile,
      setProfile,
      clinics,
      overview,
      patients,
      loading,
      error,
      reloadOverview,
      reloadClinics,
      reloadPatients,
      reloadProfile,
      reloadAll,
      selectedPatientId,
      selectedAppointmentId,
      openConsultation,
      analyticsMonth,
      setAnalyticsMonth,
      analytics,
      analyticsLoading,
      reloadAnalytics,
      reportError,
    }),
    [
      tab,
      profile,
      clinics,
      overview,
      patients,
      loading,
      error,
      reloadOverview,
      reloadClinics,
      reloadPatients,
      reloadProfile,
      reloadAll,
      selectedPatientId,
      selectedAppointmentId,
      openConsultation,
      analyticsMonth,
      analytics,
      analyticsLoading,
      reloadAnalytics,
      reportError,
    ],
  );

  return <PanelContext.Provider value={value}>{children}</PanelContext.Provider>;
}
