import React, { useEffect, useRef, useState } from 'react';
import {
  ArrowLeft,
  ArrowRight,
  Check,
  CheckCircle2,
  Clock,
  Crosshair,
  ImagePlus,
  Info,
  Loader2,
  Lock,
  MapPin,
  ShieldCheck,
  Trash2,
} from 'lucide-react';
import { validateImageFileMeta, validateReportInput } from '../shared/engine';
import { LOCATION_TYPES, SEARCH_RADII_METERS } from '../shared/geo';
import {
  REPORT_CATEGORIES,
  type LocationType,
  type ReportCategory,
  type ReportType,
} from '../shared/types';
import {
  buildSelectedLocation,
  classifyLocationAccuracy,
  computeGridPinCoordinates,
  createLocationProvider,
  DEFAULT_MAP_CENTER,
  getCurrentBrowserLocation,
  type LocationSuggestion,
} from '../lib/locationProvider';

export interface UploadProgressInfo {
  stage: string;
  percent: number;
}

export interface SubmittedReportPayload {
  type: ReportType;
  itemName: string;
  description: string;
  category: ReportCategory;
  location: string;
  locationName?: string;
  locationType?: LocationType;
  latitude?: number;
  longitude?: number;
  geohash?: string;
  exactCoordinates?: { latitude: number; longitude: number } | null;
  searchRadiusMeters?: number;
  occurredAt: string;
  privateCharacteristics: string;
  imageFiles: File[];
  imagePreviewDataUrls: string[];
  imageFile: File | null;
  imagePreviewDataUrl: string;
  onUploadProgress?: (info: UploadProgressInfo) => void;
}

interface ReportFormViewProps {
  reportType: ReportType;
  isSignedIn: boolean;
  onSubmitReport: (payload: SubmittedReportPayload) => Promise<{
    reportId: string;
    matchesFound: number;
    visualSummary?: string;
    uploadedImagesCount?: number;
  }>;
  onViewMatches: () => void;
  onViewDashboard?: () => void;
}

interface UploadedPhotoItem {
  id: string;
  file: File;
  previewUrl: string;
}

const MAX_PHOTOS = 4;

function getDefaultLocalDateTime(): string {
  const now = new Date();
  const offsetMs = now.getTimezoneOffset() * 60000;
  return new Date(now.getTime() - offsetMs).toISOString().slice(0, 16);
}

interface WorkflowCopy {
  kicker: string;
  heading: string;
  subtitle: string;
  stepLabels: [string, string, string];
  itemNamePlaceholder: string;
  itemNameWhy: string;
  categoryWhy: string;
  descriptionLabel: string;
  descriptionPlaceholder: string;
  descriptionWhy: string;
  photoLabel: string;
  photoWhy: string;
  locationLabel: string;
  locationPlaceholder: string;
  locationWhy: string;
  dateTimeLabel: string;
  dateTimeWhy: string;
  privateLabel: string;
  privatePlaceholder: string;
  privateWhy: string;
  submitLabel: string;
  afterSubmitTitle: string;
  afterSubmitSteps: string[];
}

const LOST_WORKFLOW_COPY: WorkflowCopy = {
  kicker: 'LOST ITEM REPORT',
  heading: 'Report a Lost Item',
  subtitle:
    'Walk through three short steps so our AI can compare your missing belonging against found reports across the network.',
  stepLabels: ['Item Basics', 'Photos, Place & Time', 'Private Details & Review'],
  itemNamePlaceholder: 'e.g., Brushed Steel Mechanical Chronograph or Black 35mm Camera',
  itemNameWhy: 'A clear, specific title helps both finders and the matching engine recognize the item immediately.',
  categoryWhy: 'Selecting the right category prioritizes matching against found items of the same type.',
  descriptionLabel: 'Detailed description',
  descriptionPlaceholder:
    'Include visible color, material, brand, size, wear marks, straps, or stickers. Leave hidden proof details for Step 3.',
  descriptionWhy: 'Accounts for 30% of the match score—concrete visible details produce much stronger matches.',
  photoLabel: 'Upload photographs (optional, up to 4 images)',
  photoWhy:
    'Accounts for 35% of the match score. Even an older photo of your item helps the Vision Agent compare shape, finish, and markings.',
  locationLabel: 'Last known location',
  locationPlaceholder: 'e.g., Zurich Main Station, Platform 7 Espresso Bar',
  locationWhy: 'Accounts for 20% of the match score—helps pair your report with nearby found desks and transit hubs.',
  dateTimeLabel: 'Date and approximate time lost',
  dateTimeWhy: 'Accounts for 15% of the match score—filters out items found long before yours went missing.',
  privateLabel: 'Optional identifying characteristics (kept private)',
  privatePlaceholder:
    'e.g., Engraved initials "R.K." inside the baseplate, serial ending in 4092, or a specific sticker inside a pocket.',
  privateWhy:
    'Stored in an owner-isolated vault and encrypted with AES-256-GCM during verification. Never shown publicly.',
  submitLabel: 'Submit Lost Report',
  afterSubmitTitle: 'What happens after you submit',
  afterSubmitSteps: [
    'If you attached a photo, the Vision Agent extracts color, shape, and visible traits.',
    'The Matching Agent compares your report against open found items using visual, text, location, and timing alignment.',
    'When a potential match appears, you will receive an in-app notification to review and verify ownership privately.',
    'No item is handed over without private ownership verification and explicit human confirmation.',
  ],
};

const FOUND_WORKFLOW_COPY: WorkflowCopy = {
  kicker: 'FOUND ITEM REPORT',
  heading: 'Report a Found Item',
  subtitle:
    'Log the item you found in three clear steps. Public details help the rightful owner locate it while private details protect against false claims.',
  stepLabels: ['Item Basics', 'Photos, Place & Time', 'Distinguishing Proof & Review'],
  itemNamePlaceholder: 'e.g., Espresso Leather Folio Briefcase or Silver Over-Ear Headphones',
  itemNameWhy: 'Give an objective name describing the item without giving away hidden identifying codes.',
  categoryWhy: 'Helps match your found submission directly against lost reports in the same category.',
  descriptionLabel: 'Public description',
  descriptionPlaceholder:
    'Describe outer color, material, visible wear, and general appearance. Do NOT include hidden serial numbers, passwords, or contents inside pockets here.',
  descriptionWhy: 'Used for 30% of AI matching while keeping sensitive proof reserved for ownership checks.',
  photoLabel: 'Upload photographs (optional, up to 4 images)',
  photoWhy:
    'Drives 35% visual similarity matching. Avoid photographing personal ID numbers, cards, or hidden engravings directly.',
  locationLabel: 'Location where found',
  locationPlaceholder: 'e.g., Central Rail Platform 4 Bench or Odeon Corner Café',
  locationWhy: 'Drives 20% location proximity matching so the owner knows it was recovered along their route.',
  dateTimeLabel: 'Date and approximate time found',
  dateTimeWhy: 'Drives 15% timeline compatibility so matches align realistically with when the item went missing.',
  privateLabel: 'Optional distinguishing characteristics (never shown to claimants)',
  privatePlaceholder:
    'e.g., Blue silk inner pocket containing a transit card, small initials etched inside clasp, or lock screen wallpaper.',
  privateWhy:
    'Never exposed to people claiming ownership. Our Verification Agent encrypts these details with AES-256-GCM and uses them only to test whether a claimant is the true owner.',
  submitLabel: 'Submit Found Report',
  afterSubmitTitle: 'What happens after you submit a found item',
  afterSubmitSteps: [
    'Your public description and primary photo are analyzed by the Vision and Matching Agents to find open lost reports.',
    'Optional distinguishing traits remain sealed in a private vault and are NEVER revealed to claimants.',
    'If a potential owner comes forward, the Verification Agent asks private challenge questions based on those hidden traits.',
    'You—or a designated lost-and-found desk reviewer—must explicitly confirm ownership before approving collection and physical handover.',
  ],
};

export const ReportFormView: React.FC<ReportFormViewProps> = ({
  reportType,
  isSignedIn,
  onSubmitReport,
  onViewMatches,
  onViewDashboard,
}) => {
  const isLost = reportType === 'lost';
  const copy = isLost ? LOST_WORKFLOW_COPY : FOUND_WORKFLOW_COPY;
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const [step, setStep] = useState<1 | 2 | 3>(1);
  const [itemName, setItemName] = useState('');
  const [category, setCategory] = useState<ReportCategory>('Electronics');
  const [description, setDescription] = useState('');
  const [location, setLocation] = useState('');
  const [locationType, setLocationType] = useState<LocationType>('venue');
  const [searchRadiusMeters, setSearchRadiusMeters] = useState<number>(SEARCH_RADII_METERS.city);
  const [pickedGeo, setPickedGeo] = useState<{
    latitude: number;
    longitude: number;
    geohash: string;
    exactLatitude: number;
    exactLongitude: number;
    accuracyMeters?: number;
  } | null>(null);
  const [mapCenter, setMapCenter] = useState<{ latitude: number; longitude: number }>(
    DEFAULT_MAP_CENTER,
  );
  const [pinPercent, setPinPercent] = useState<{ x: number; y: number } | null>(null);
  const [locatingGps, setLocatingGps] = useState(false);
  const [geoStatusError, setGeoStatusError] = useState('');
  const [occurredAt, setOccurredAt] = useState(getDefaultLocalDateTime);
  const [privateCharacteristics, setPrivateCharacteristics] = useState('');
  const [photos, setPhotos] = useState<UploadedPhotoItem[]>([]);
  const [locationSuggestions, setLocationSuggestions] = useState<LocationSuggestion[]>([]);

  useEffect(() => {
    let active = true;
    const timer = setTimeout(() => {
      void createLocationProvider()
        .searchPlaces(location)
        .then((results) => {
          if (active) setLocationSuggestions(results.slice(0, 5));
        })
        .catch(() => {
          if (active) setLocationSuggestions([]);
        });
    }, location.trim().length >= 3 ? 250 : 0);
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [location]);

  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const [imageError, setImageError] = useState('');
  const [submitError, setSubmitError] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [uploadProgress, setUploadProgress] = useState<UploadProgressInfo | null>(null);
  const [receipt, setReceipt] = useState<{
    reportId: string;
    itemName: string;
    matchesFound: number;
    visualSummary?: string;
    hasPrivateDetails: boolean;
    uploadedImagesCount: number;
  } | null>(null);

  const clearFieldError = (field: string) => {
    setFieldErrors((prev) => {
      if (!prev[field]) return prev;
      const next = { ...prev };
      delete next[field];
      return next;
    });
  };

  const handleFilesSelected = (fileList: FileList | null) => {
    setImageError('');
    if (!fileList || fileList.length === 0) return;

    const incoming = Array.from(fileList);
    if (photos.length + incoming.length > MAX_PHOTOS) {
      setImageError(`You can attach up to ${MAX_PHOTOS} photographs per report.`);
    }

    const slotsRemaining = Math.max(0, MAX_PHOTOS - photos.length);
    const toProcess = incoming.slice(0, slotsRemaining);

    for (const file of toProcess) {
      const validation = validateImageFileMeta(file);
      if (!validation.valid) {
        setImageError(validation.error || 'Invalid photograph selected.');
        continue;
      }

      const reader = new FileReader();
      reader.onload = () => {
        if (typeof reader.result === 'string') {
          const previewUrl = reader.result;
          setPhotos((prev) => {
            if (prev.length >= MAX_PHOTOS) return prev;
            return [
              ...prev,
              {
                id: `${file.name}_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
                file,
                previewUrl,
              },
            ];
          });
        }
      };
      reader.readAsDataURL(file);
    }

    if (fileInputRef.current) {
      fileInputRef.current.value = '';
    }
  };

  const removePhoto = (photoId: string) => {
    setPhotos((prev) => prev.filter((p) => p.id !== photoId));
    setImageError('');
  };

  const validateStep = (targetStep: 1 | 2 | 3): boolean => {
    const errors: Record<string, string> = {};

    if (targetStep === 1) {
      if (itemName.trim().length < 2) {
        errors.itemName = 'Enter a clear item name (at least 2 characters).';
      }
      if (description.trim().length < 10) {
        errors.description = 'Add at least 10 characters describing color, material, or visible traits.';
      }
    }

    if (targetStep === 2) {
      if (location.trim().length < 2) {
        errors.location = isLost
          ? 'Enter the last known location where you saw the item.'
          : 'Enter the location where the item was found.';
      }
      if (!occurredAt || Number.isNaN(Date.parse(occurredAt))) {
        errors.occurredAt = 'Select a valid date and approximate time.';
      }
    }

    if (targetStep === 3) {
      const trimmedPrivate = privateCharacteristics.trim();
      if (trimmedPrivate.length > 0 && trimmedPrivate.length < 5) {
        errors.privateCharacteristics =
          'If provided, enter at least 5 characters so the Verification Agent can form clear ownership questions.';
      }
    }

    if (Object.keys(errors).length > 0) {
      setFieldErrors(errors);
      return false;
    }

    setFieldErrors({});
    return true;
  };

  const handleNext = () => {
    if (step === 1 && validateStep(1)) {
      setStep(2);
    } else if (step === 2 && validateStep(2)) {
      setStep(3);
    }
  };

  const handleBack = () => {
    setFieldErrors({});
    if (step === 2) setStep(1);
    else if (step === 3) setStep(2);
  };

  const handleStepTabClick = (target: 1 | 2 | 3) => {
    if (target < step) {
      setFieldErrors({});
      setStep(target);
      return;
    }
    if (target === 2 && step === 1 && validateStep(1)) {
      setStep(2);
    }
    if (target === 3 && step === 2 && validateStep(2)) {
      setStep(3);
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (step !== 3) {
      handleNext();
      return;
    }
    setSubmitError('');

    const parsed = validateReportInput({
      type: reportType,
      itemName,
      category,
      description,
      location,
      occurredAt: occurredAt ? new Date(occurredAt).toISOString() : '',
      privateCharacteristics,
    });

    if (!parsed.success || !parsed.data) {
      setFieldErrors(parsed.errors);
      if (parsed.errors.itemName || parsed.errors.description) {
        setStep(1);
      } else if (parsed.errors.location || parsed.errors.occurredAt) {
        setStep(2);
      } else {
        setStep(3);
      }
      return;
    }

    const primaryPhoto = photos[0] ?? null;
    const allFiles = photos.map((p) => p.file);
    const allPreviewUrls = photos.map((p) => p.previewUrl);

    setFieldErrors({});
    setSubmitting(true);
    setUploadProgress({
      stage:
        allFiles.length > 0
          ? isSignedIn
            ? `Uploading ${allFiles.length} photograph${allFiles.length === 1 ? '' : 's'}...`
            : 'Preparing photograph previews...'
          : 'Saving report and running AI matching...',
      percent: allFiles.length > 0 ? 10 : 50,
    });
    try {
      const result = await onSubmitReport({
        type: parsed.data.type,
        itemName: parsed.data.itemName,
        description: parsed.data.description,
        category: parsed.data.category,
        location: parsed.data.location,
        locationName: parsed.data.location,
        locationType,
        latitude: pickedGeo?.latitude,
        longitude: pickedGeo?.longitude,
        geohash: pickedGeo?.geohash,
        exactCoordinates: pickedGeo
          ? { latitude: pickedGeo.exactLatitude, longitude: pickedGeo.exactLongitude }
          : null,
        searchRadiusMeters,
        occurredAt: parsed.data.occurredAt,
        privateCharacteristics: parsed.data.privateCharacteristics,
        imageFiles: allFiles,
        imagePreviewDataUrls: allPreviewUrls,
        imageFile: primaryPhoto?.file ?? null,
        imagePreviewDataUrl: primaryPhoto?.previewUrl ?? '',
        onUploadProgress: (info) => setUploadProgress(info),
      });

      setReceipt({
        reportId: result.reportId,
        itemName: parsed.data.itemName,
        matchesFound: result.matchesFound,
        visualSummary: result.visualSummary,
        hasPrivateDetails: parsed.data.privateCharacteristics.length >= 5,
        uploadedImagesCount: result.uploadedImagesCount ?? allFiles.length,
      });
    } catch (err) {
      setSubmitError(err instanceof Error ? err.message : 'Unable to submit report. Please retry.');
    } finally {
      setSubmitting(false);
      setUploadProgress(null);
    }
  };

  const resetForm = () => {
    setReceipt(null);
    setStep(1);
    setItemName('');
    setCategory('Electronics');
    setDescription('');
    setLocation('');
    setLocationType('venue');
    setSearchRadiusMeters(SEARCH_RADII_METERS.city);
    setPickedGeo(null);
    setMapCenter(DEFAULT_MAP_CENTER);
    setPinPercent(null);
    setGeoStatusError('');
    setOccurredAt(getDefaultLocalDateTime());
    setPrivateCharacteristics('');
    setPhotos([]);
    setFieldErrors({});
    setImageError('');
    setSubmitError('');
  };

  // --- Dedicated Confirmation Screen after Submission ---
  if (receipt) {
    return (
      <div className="max-w-3xl space-y-8 animate-editorial-in">
        <div
          role="status"
          className="border border-[#191919] bg-white p-7 sm:p-10 space-y-6"
        >
          <div className="flex items-start gap-4">
            <div className="w-10 h-10 bg-[#1F6E4A]/10 border border-[#1F6E4A]/30 flex items-center justify-center shrink-0">
              <CheckCircle2 className="w-5 h-5 text-[#1F6E4A]" aria-hidden="true" />
            </div>
            <div className="space-y-1.5 min-w-0">
              <p className="font-mono-tech text-xs text-[#1F6E4A] font-medium">
                {isLost ? 'LOST REPORT SUBMITTED' : 'FOUND REPORT SUBMITTED'}
              </p>
              <h2 className="font-display text-2xl sm:text-3xl font-semibold tracking-[-0.025em] text-[#191919]">
                Your report is live and matching is complete.
              </h2>
              <p className="text-sm text-[#575550] leading-relaxed">
                &ldquo;{receipt.itemName}&rdquo; has been logged under reference{' '}
                <span className="font-mono-tech text-[#191919]">{receipt.reportId}</span>
                {receipt.uploadedImagesCount > 0
                  ? ` with ${receipt.uploadedImagesCount} photograph${receipt.uploadedImagesCount === 1 ? '' : 's'} attached.`
                  : '.'}
              </p>
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 border border-[#E5E3DE] bg-[#F7F6F2] divide-y sm:divide-y-0 sm:divide-x divide-[#E5E3DE]">
            <div className="p-4 space-y-1">
              <p className="text-xs text-[#615F59]">Potential Matches Found</p>
              <p className="font-mono-tech text-2xl font-semibold text-[#C66A42] tabular-nums">
                {receipt.matchesFound}
              </p>
            </div>
            <div className="p-4 space-y-1">
              <p className="text-xs text-[#615F59]">Private Proof Vault</p>
              <p className="text-sm font-semibold text-[#191919]">
                {receipt.hasPrivateDetails ? 'Saved & Isolated' : 'Optional (Not Added)'}
              </p>
            </div>
            <div className="p-4 space-y-1">
              <p className="text-xs text-[#615F59]">Next Step</p>
              <p className="text-sm font-semibold text-[#191919]">
                {receipt.matchesFound > 0 ? 'View Potential Matches' : 'Return to Dashboard'}
              </p>
            </div>
          </div>

          {receipt.visualSummary ? (
            <div className="border border-[#E5E3DE] bg-[#F7F6F2] p-4 space-y-1">
              <p className="text-xs font-medium text-[#777777]">Photo Summary</p>
              <p className="text-xs text-[#191919] leading-relaxed">{receipt.visualSummary}</p>
            </div>
          ) : null}

          <div className="border-t border-[#E5E3DE] pt-6 flex flex-wrap items-center gap-3">
            <button
              type="button"
              onClick={onViewMatches}
              className="inline-flex items-center gap-2 px-5 py-3 bg-[#191919] text-[#F7F6F2] text-sm font-medium hover:bg-[#C66A42] transition-colors cursor-pointer"
            >
              <span>
                {receipt.matchesFound > 0
                  ? `View ${receipt.matchesFound} Potential Match${receipt.matchesFound === 1 ? '' : 'es'}`
                  : 'View Matches'}
              </span>
              <ArrowRight className="w-4 h-4" aria-hidden="true" />
            </button>
            {onViewDashboard ? (
              <button
                type="button"
                onClick={onViewDashboard}
                className="px-5 py-3 border border-[#191919] text-[#191919] text-sm font-medium hover:bg-[#191919] hover:text-[#F7F6F2] transition-colors cursor-pointer"
              >
                Go to Dashboard
              </button>
            ) : null}
            <button
              type="button"
              onClick={resetForm}
              className="px-4 py-3 text-sm text-[#575550] hover:text-[#191919] cursor-pointer"
            >
              Submit Another Report
            </button>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="max-w-4xl space-y-8 animate-editorial-in">
      {/* Page Header */}
      <div className="border-b border-[#E5E3DE] pb-6 space-y-2">
        <p
          className={`font-mono-tech text-xs tracking-[0.12em] font-medium ${
            isLost ? 'text-[#C66A42]' : 'text-[#1F6E4A]'
          }`}
        >
          {copy.kicker}
        </p>
        <h2 className="font-display text-3xl font-semibold tracking-[-0.03em] text-[#191919]">
          {copy.heading}
        </h2>
        <p className="text-sm text-[#575550] max-w-2xl leading-relaxed">{copy.subtitle}</p>
      </div>

      {/* Step Progress Indicator */}
      <nav aria-label="Report progress" className="border border-[#E5E3DE] bg-white">
        <ol className="grid grid-cols-1 sm:grid-cols-3 divide-y sm:divide-y-0 sm:divide-x divide-[#E5E3DE]">
          {copy.stepLabels.map((label, idx) => {
            const stepNum = (idx + 1) as 1 | 2 | 3;
            const isCurrent = step === stepNum;
            const isCompleted = step > stepNum;
            return (
              <li key={label}>
                <button
                  type="button"
                  onClick={() => handleStepTabClick(stepNum)}
                  aria-current={isCurrent ? 'step' : undefined}
                  className={`w-full text-left px-5 py-4 flex items-center gap-3 transition-colors cursor-pointer ${
                    isCurrent
                      ? 'bg-[#191919] text-[#F7F6F2]'
                      : isCompleted
                      ? 'bg-[#F7F6F2] text-[#191919] hover:bg-[#EFECE6]'
                      : 'bg-white text-[#615F59] hover:bg-[#F7F6F2]/60'
                  }`}
                >
                  <span
                    className={`w-6 h-6 shrink-0 flex items-center justify-center font-mono-tech text-xs border ${
                      isCurrent
                        ? 'border-[#F7F6F2] text-[#F7F6F2]'
                        : isCompleted
                        ? 'border-[#1F6E4A] bg-[#1F6E4A] text-white'
                        : 'border-[#C7C4BC] text-[#615F59]'
                    }`}
                  >
                    {isCompleted ? <Check className="w-3.5 h-3.5" aria-hidden="true" /> : stepNum}
                  </span>
                  <div className="min-w-0">
                    <span className="block font-mono-tech text-[10px] opacity-75">
                      Step {stepNum} of 3
                    </span>
                    <span className="block text-sm font-medium truncate">{label}</span>
                  </div>
                </button>
              </li>
            );
          })}
        </ol>
      </nav>

      {submitError ? (
        <div role="alert" className="border border-[#A82828] bg-red-50/70 p-4 text-xs text-[#7F1D1D]">
          {submitError}
        </div>
      ) : null}

      <form onSubmit={handleSubmit} noValidate className="border border-[#E5E3DE] bg-white p-6 sm:p-8 lg:p-9 space-y-7">
        {/* STEP 1: Item Name, Category, Detailed Description */}
        {step === 1 ? (
          <div className="space-y-6">
            <div className="space-y-1">
              <h3 className="font-display text-xl font-semibold text-[#191919]">
                1. Tell us about the item
              </h3>
              <p className="text-xs text-[#575550]">
                Start with clear, observable details so our Matching Agent can compare it accurately.
              </p>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-12 gap-6">
              <div className="md:col-span-7 space-y-2">
                <label htmlFor="report-item-name" className="block text-sm font-medium text-[#191919]">
                  Item name <span className="text-[#C66A42]">*</span>
                </label>
                <input
                  id="report-item-name"
                  type="text"
                  value={itemName}
                  onChange={(e) => {
                    setItemName(e.target.value);
                    clearFieldError('itemName');
                  }}
                  placeholder={copy.itemNamePlaceholder}
                  maxLength={120}
                  required
                  aria-invalid={Boolean(fieldErrors.itemName)}
                  className="w-full px-3.5 py-2.5 bg-[#F7F6F2] border border-[#E5E3DE] text-sm text-[#191919] focus:border-[#191919] focus:bg-white focus:outline-none"
                />
                <p className="text-xs text-[#615F59]">{copy.itemNameWhy}</p>
                {fieldErrors.itemName ? (
                  <p role="alert" className="text-xs font-medium text-[#A82828]">
                    {fieldErrors.itemName}
                  </p>
                ) : null}
              </div>

              <div className="md:col-span-5 space-y-2">
                <label htmlFor="report-category" className="block text-sm font-medium text-[#191919]">
                  Category <span className="text-[#C66A42]">*</span>
                </label>
                <select
                  id="report-category"
                  value={category}
                  onChange={(e) => setCategory(e.target.value as ReportCategory)}
                  className="w-full px-3.5 py-2.5 bg-[#F7F6F2] border border-[#E5E3DE] text-sm text-[#191919] focus:border-[#191919] focus:bg-white focus:outline-none"
                >
                  {REPORT_CATEGORIES.map((cat) => (
                    <option key={cat} value={cat}>
                      {cat}
                    </option>
                  ))}
                </select>
                <p className="text-xs text-[#615F59]">{copy.categoryWhy}</p>
              </div>
            </div>

            <div className="space-y-2">
              <div className="flex items-center justify-between gap-2">
                <label htmlFor="report-description" className="block text-sm font-medium text-[#191919]">
                  {copy.descriptionLabel} <span className="text-[#C66A42]">*</span>
                </label>
                <span className="font-mono-tech text-[11px] text-[#615F59] tabular-nums">
                  {description.trim().length} / 1500
                </span>
              </div>
              <textarea
                id="report-description"
                rows={4}
                value={description}
                onChange={(e) => {
                  setDescription(e.target.value);
                  clearFieldError('description');
                }}
                placeholder={copy.descriptionPlaceholder}
                maxLength={1500}
                required
                aria-invalid={Boolean(fieldErrors.description)}
                className="w-full px-3.5 py-2.5 bg-[#F7F6F2] border border-[#E5E3DE] text-sm text-[#191919] focus:border-[#191919] focus:bg-white focus:outline-none resize-y"
              />
              <p className="text-xs text-[#615F59]">{copy.descriptionWhy}</p>
              {fieldErrors.description ? (
                <p role="alert" className="text-xs font-medium text-[#A82828]">
                  {fieldErrors.description}
                </p>
              ) : null}
            </div>
          </div>
        ) : null}

        {/* STEP 2: Photographs, Location, Date & Time */}
        {step === 2 ? (
          <div className="space-y-7">
            <div className="space-y-1">
              <h3 className="font-display text-xl font-semibold text-[#191919]">
                2. Photographs, location, and timing
              </h3>
              <p className="text-xs text-[#575550]">
                Photographs, place, and time account for 70% of FINDR&apos;s match confidence.
              </p>
            </div>

            {/* Multi-photo Upload with Previews */}
            <div className="space-y-2.5">
              <label htmlFor="report-photo-upload" className="block text-sm font-medium text-[#191919]">
                {copy.photoLabel}
              </label>
              <div className="border border-dashed border-[#C7C4BC] bg-[#F7F6F2] p-5 space-y-4">
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                  <div className="flex items-start gap-3 text-xs text-[#575550]">
                    <ImagePlus className="w-5 h-5 text-[#615F59] shrink-0 mt-0.5" aria-hidden="true" />
                    <div className="space-y-0.5">
                      <p className="font-medium text-[#191919]">
                        JPEG, JPG, PNG, or WebP · Max 5 MB per photo · Up to {MAX_PHOTOS} images
                      </p>
                      <p>{copy.photoWhy}</p>
                    </div>
                  </div>
                  <label
                    htmlFor="report-photo-upload"
                    className="px-4 py-2.5 bg-white border border-[#191919] text-xs font-medium text-[#191919] hover:bg-[#191919] hover:text-[#F7F6F2] transition-colors whitespace-nowrap shrink-0 cursor-pointer text-center"
                  >
                    {photos.length > 0 ? `Add Photo (${photos.length}/${MAX_PHOTOS})` : 'Upload Photograph'}
                  </label>
                </div>

                <input
                  ref={fileInputRef}
                  id="report-photo-upload"
                  type="file"
                  multiple
                  accept="image/jpeg,image/jpg,image/png,image/webp,.jpg,.jpeg,.png,.webp"
                  onChange={(e) => handleFilesSelected(e.target.files)}
                  className="sr-only"
                />

                {photos.length > 0 ? (
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-2 border-t border-[#E5E3DE]">
                    {photos.map((photo, idx) => (
                      <div
                        key={photo.id}
                        className="flex items-center gap-3 bg-white border border-[#E5E3DE] p-2.5"
                      >
                        <img
                          src={photo.previewUrl}
                          alt={`Uploaded item preview ${idx + 1}`}
                          className="w-20 h-16 object-cover border border-[#E5E3DE] shrink-0 bg-[#EFECE6]"
                        />
                        <div className="min-w-0 flex-1 space-y-1">
                          <p className="text-xs font-medium text-[#191919] truncate">
                            {photo.file.name}
                          </p>
                          <p className="font-mono-tech text-[11px] text-[#615F59]">
                            {(photo.file.size / 1024).toFixed(0)} KB
                            {idx === 0 ? ' · Primary Vision photo' : ''}
                          </p>
                          <button
                            type="button"
                            onClick={() => removePhoto(photo.id)}
                            className="inline-flex items-center gap-1 text-xs text-[#A82828] hover:underline cursor-pointer"
                          >
                            <Trash2 className="w-3 h-3" aria-hidden="true" />
                            <span>Remove</span>
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>
                ) : null}
              </div>
              {imageError ? (
                <p role="alert" className="text-xs font-medium text-[#A82828]">
                  {imageError}
                </p>
              ) : null}
            </div>

            {/* Location & Date/Time */}
            <div className="grid grid-cols-1 md:grid-cols-12 gap-6">
              <div className="md:col-span-7 space-y-2">
                <label
                  htmlFor="report-location"
                  className="flex items-center gap-1.5 text-sm font-medium text-[#191919]"
                >
                  <MapPin className="w-4 h-4 text-[#C66A42]" aria-hidden="true" />
                  <span>
                    {copy.locationLabel} <span className="text-[#C66A42]">*</span>
                  </span>
                </label>
                <input
                  id="report-location"
                  type="text"
                  value={location}
                  onChange={(e) => {
                    setLocation(e.target.value);
                    clearFieldError('location');
                  }}
                  placeholder={copy.locationPlaceholder}
                  maxLength={200}
                  required
                  aria-invalid={Boolean(fieldErrors.location)}
                  className="w-full px-3.5 py-2.5 bg-[#F7F6F2] border border-[#E5E3DE] text-sm text-[#191919] focus:border-[#191919] focus:bg-white focus:outline-none"
                />
                <p className="text-xs text-[#615F59]">{copy.locationWhy}</p>
                {fieldErrors.location ? (
                  <p role="alert" className="text-xs font-medium text-[#A82828]">
                    {fieldErrors.location}
                  </p>
                ) : null}
              </div>

              <div className="md:col-span-5 space-y-2">
                <label
                  htmlFor="report-occurred-at"
                  className="flex items-center gap-1.5 text-sm font-medium text-[#191919]"
                >
                  <Clock className="w-4 h-4 text-[#C66A42]" aria-hidden="true" />
                  <span>
                    {copy.dateTimeLabel} <span className="text-[#C66A42]">*</span>
                  </span>
                </label>
                <input
                  id="report-occurred-at"
                  type="datetime-local"
                  value={occurredAt}
                  onChange={(e) => {
                    setOccurredAt(e.target.value);
                    clearFieldError('occurredAt');
                  }}
                  required
                  aria-invalid={Boolean(fieldErrors.occurredAt)}
                  className="w-full px-3.5 py-2.5 bg-[#F7F6F2] border border-[#E5E3DE] text-sm font-mono-tech text-[#191919] focus:border-[#191919] focus:bg-white focus:outline-none"
                />
                <p className="text-xs text-[#615F59]">{copy.dateTimeWhy}</p>
                {fieldErrors.occurredAt ? (
                  <p role="alert" className="text-xs font-medium text-[#A82828]">
                    {fieldErrors.occurredAt}
                  </p>
                ) : null}
              </div>
            </div>

            {/* Structured Location Type, Search Radius, Browser Geolocation & Approximate Map Pin */}
            <div className="border border-[#E5E3DE] bg-[#F7F6F2] p-4 sm:p-5 space-y-4">
              <div className="grid grid-cols-1 sm:grid-cols-12 gap-4 items-end">
                <div className="sm:col-span-4 space-y-1.5">
                  <label
                    htmlFor="report-location-type"
                    className="block text-xs font-medium text-[#191919]"
                  >
                    Location type
                  </label>
                  <select
                    id="report-location-type"
                    value={locationType}
                    onChange={(e) => setLocationType(e.target.value as LocationType)}
                    className="w-full px-3 py-2 bg-white border border-[#E5E3DE] text-xs text-[#191919] focus:border-[#191919] focus:outline-none"
                  >
                    {LOCATION_TYPES.map((locType) => (
                      <option key={locType} value={locType}>
                        {locType.charAt(0).toUpperCase() + locType.slice(1)}
                      </option>
                    ))}
                  </select>
                </div>

                <div className="sm:col-span-4 space-y-1.5">
                  <label
                    htmlFor="report-search-radius"
                    className="block text-xs font-medium text-[#191919]"
                  >
                    Match search radius
                  </label>
                  <select
                    id="report-search-radius"
                    value={searchRadiusMeters}
                    onChange={(e) => setSearchRadiusMeters(Number(e.target.value))}
                    className="w-full px-3 py-2 bg-white border border-[#E5E3DE] text-xs text-[#191919] focus:border-[#191919] focus:outline-none"
                  >
                    <option value={SEARCH_RADII_METERS.venue}>Same venue (500 m)</option>
                    <option value={SEARCH_RADII_METERS.nearby}>Nearby area (2 km)</option>
                    <option value={SEARCH_RADII_METERS.city}>City-wide (10 km)</option>
                  </select>
                </div>

                <div className="sm:col-span-4 space-y-1.5">
                  <span className="block text-xs font-medium text-[#191919]">
                    Current area
                  </span>
                  <button
                    type="button"
                    disabled={locatingGps}
                    onClick={() => {
                      setGeoStatusError('');
                      setLocatingGps(true);
                      void getCurrentBrowserLocation()
                        .then((selected) => {
                          setLocation(selected.locationName);
                          setLocationType(selected.locationType);
                          setMapCenter({
                            latitude: selected.latitude,
                            longitude: selected.longitude,
                          });
                          setPickedGeo({
                            latitude: selected.latitude,
                            longitude: selected.longitude,
                            geohash: selected.geohash,
                            exactLatitude: selected.exactLatitude,
                            exactLongitude: selected.exactLongitude,
                            accuracyMeters: selected.accuracyMeters,
                          });
                          setPinPercent({ x: 50, y: 50 });
                          clearFieldError('location');
                        })
                        .catch((err) => {
                          setGeoStatusError(
                            err instanceof Error
                              ? err.message
                              : 'Unable to acquire device location.',
                          );
                        })
                        .finally(() => setLocatingGps(false));
                    }}
                    className="w-full inline-flex items-center justify-center gap-1.5 px-3 py-2 bg-white border border-[#191919] text-xs font-medium text-[#191919] hover:bg-[#191919] hover:text-[#F7F6F2] transition-colors cursor-pointer disabled:opacity-50"
                  >
                    {locatingGps ? (
                      <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden="true" />
                    ) : (
                      <Crosshair className="w-3.5 h-3.5" aria-hidden="true" />
                    )}
                    <span>{locatingGps ? 'Locating...' : 'Use My Location'}</span>
                  </button>
                </div>
              </div>

              {geoStatusError ? (
                <p role="alert" className="text-xs text-[#A82828]">
                  {geoStatusError}
                </p>
              ) : null}

              {locationSuggestions.length > 0 ? (
                <div className="space-y-1.5">
                  <span className="block text-xs font-medium text-[#191919]">
                    Matching addresses &amp; public hubs
                  </span>
                  <div className="flex flex-wrap gap-1.5">
                    {locationSuggestions.map((preset) => (
                      <button
                        key={preset.id}
                        type="button"
                        onClick={() => {
                          setGeoStatusError('');
                          const built = buildSelectedLocation({
                            locationName: preset.locationName,
                            locationType: preset.locationType,
                            latitude: preset.latitude,
                            longitude: preset.longitude,
                          });
                          setLocation(built.locationName);
                          setLocationType(built.locationType);
                          setMapCenter({
                            latitude: built.latitude,
                            longitude: built.longitude,
                          });
                          setPickedGeo({
                            latitude: built.latitude,
                            longitude: built.longitude,
                            geohash: built.geohash,
                            exactLatitude: built.exactLatitude,
                            exactLongitude: built.exactLongitude,
                          });
                          setPinPercent({ x: 50, y: 50 });
                          clearFieldError('location');
                        }}
                        className="px-2.5 py-1.5 bg-white border border-[#E5E3DE] text-[11px] text-[#191919] hover:border-[#191919] transition-colors cursor-pointer"
                      >
                        {preset.locationName.split(',')[0]}
                        {preset.source === 'nominatim' ? ` · ${preset.areaLabel}` : ''}
                      </button>
                    ))}
                  </div>
                </div>
              ) : null}

              <div className="space-y-2">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-xs font-medium text-[#191919]">
                    Approximate map pin (click to adjust area around {mapCenter.latitude.toFixed(2)},{' '}
                    {mapCenter.longitude.toFixed(2)})
                  </span>
                  {pickedGeo ? (
                    <button
                      type="button"
                      onClick={() => {
                        setPickedGeo(null);
                        setPinPercent(null);
                        setGeoStatusError('');
                      }}
                      className="text-[11px] text-[#777777] hover:text-[#191919] underline cursor-pointer"
                    >
                      Clear pin
                    </button>
                  ) : null}
                </div>

                <button
                  type="button"
                  aria-label="Drop approximate location pin on area map"
                  onClick={(e) => {
                    const rect = e.currentTarget.getBoundingClientRect();
                    const relX = Math.min(1, Math.max(0, (e.clientX - rect.left) / rect.width));
                    const relY = Math.min(1, Math.max(0, (e.clientY - rect.top) / rect.height));
                    const pinCoords = computeGridPinCoordinates(mapCenter, relX, relY);
                    setGeoStatusError('');
                    void createLocationProvider()
                      .reverseGeocode(pinCoords.latitude, pinCoords.longitude)
                      .then((reversed) => {
                        const built = buildSelectedLocation({
                          locationName: location.trim() || reversed.locationName,
                          locationType,
                          latitude: pinCoords.latitude,
                          longitude: pinCoords.longitude,
                        });
                        if (!location.trim()) {
                          setLocation(built.locationName);
                          clearFieldError('location');
                        }
                        setPickedGeo({
                          latitude: built.latitude,
                          longitude: built.longitude,
                          geohash: built.geohash,
                          exactLatitude: built.exactLatitude,
                          exactLongitude: built.exactLongitude,
                        });
                        setPinPercent({ x: Math.round(relX * 100), y: Math.round(relY * 100) });
                      });
                  }}
                  className="relative w-full h-28 bg-white border border-[#E5E3DE] hover:border-[#191919] transition-colors cursor-crosshair overflow-hidden text-left"
                >
                  <div
                    aria-hidden="true"
                    className="absolute inset-0 opacity-40"
                    style={{
                      backgroundImage:
                        'linear-gradient(to right, #E5E3DE 1px, transparent 1px), linear-gradient(to bottom, #E5E3DE 1px, transparent 1px)',
                      backgroundSize: '24px 24px',
                    }}
                  />
                  {pinPercent ? (
                    <span
                      className="absolute -translate-x-1/2 -translate-y-1/2 w-5 h-5 rounded-full bg-[#C66A42] border-2 border-white shadow-sm flex items-center justify-center"
                      style={{ left: `${pinPercent.x}%`, top: `${pinPercent.y}%` }}
                    >
                      <span className="w-1.5 h-1.5 rounded-full bg-white" />
                    </span>
                  ) : (
                    <span className="relative z-10 flex items-center justify-center h-full text-xs text-[#777777] px-3 text-center">
                      Use My Location, pick a matching address, or click the grid to attach approximate coordinates
                    </span>
                  )}
                </button>

                {pickedGeo ? (
                  <div className="space-y-1">
                    <p className="text-[11px] text-[#615F59]">
                      Approximate zone saved (geohash{' '}
                      <span className="font-mono-tech">{pickedGeo.geohash}</span>
                      {pickedGeo.accuracyMeters
                        ? ` · ${classifyLocationAccuracy(pickedGeo.accuracyMeters).label}`
                        : ''}
                      ). Public listings store only precision-6 coarsened coordinates (~600m–1.2km);
                      exact pins remain private.
                    </p>
                    {pickedGeo.accuracyMeters &&
                    classifyLocationAccuracy(pickedGeo.accuracyMeters).warning ? (
                      <p className="text-[11px] text-[#9A5B13]">
                        {classifyLocationAccuracy(pickedGeo.accuracyMeters).warning}
                      </p>
                    ) : null}
                  </div>
                ) : (
                  <p className="text-[11px] text-[#615F59]">
                    Optional — approximate coordinates enable Firestore geohash nearby prefiltering (
                    {searchRadiusMeters >= 1000
                      ? `${searchRadiusMeters / 1000} km`
                      : `${searchRadiusMeters} m`}
                    ) without exposing exact addresses.
                  </p>
                )}
              </div>
            </div>
          </div>
        ) : null}

        {/* STEP 3: Optional Private Identifying Details + Review + What Happens Next */}
        {step === 3 ? (
          <div className="space-y-7">
            <div className="space-y-1">
              <h3 className="font-display text-xl font-semibold text-[#191919]">
                3. Private proof details &amp; final review
              </h3>
              <p className="text-xs text-[#575550]">
                Optional details here protect ownership verification without appearing on any public
                listing.
              </p>
            </div>

            {/* Private Characteristics Vault Field */}
            <div className="border border-[#E5E3DE] bg-[#F7F6F2] p-5 space-y-3">
              <div className="flex items-start gap-2.5">
                <Lock className="w-4 h-4 text-[#C66A42] shrink-0 mt-0.5" aria-hidden="true" />
                <div className="space-y-1">
                  <label
                    htmlFor="report-private-details"
                    className="block text-sm font-semibold text-[#191919]"
                  >
                    {copy.privateLabel}
                  </label>
                  <p className="text-xs text-[#575550] leading-relaxed">{copy.privateWhy}</p>
                </div>
              </div>
              <textarea
                id="report-private-details"
                rows={3}
                value={privateCharacteristics}
                onChange={(e) => {
                  setPrivateCharacteristics(e.target.value);
                  clearFieldError('privateCharacteristics');
                }}
                placeholder={copy.privatePlaceholder}
                maxLength={1000}
                aria-invalid={Boolean(fieldErrors.privateCharacteristics)}
                className="w-full px-3.5 py-2.5 bg-white border border-[#E5E3DE] text-sm text-[#191919] focus:border-[#191919] focus:outline-none resize-y"
              />
              {fieldErrors.privateCharacteristics ? (
                <p role="alert" className="text-xs font-medium text-[#A82828]">
                  {fieldErrors.privateCharacteristics}
                </p>
              ) : (
                <p className="text-[11px] text-[#615F59]">
                  Optional — leave blank if there are no hidden markings, or enter at least 5
                  characters to enable automated private ownership challenge questions.
                </p>
              )}
            </div>

            {/* Compact Review Summary */}
            <div className="border border-[#E5E3DE] bg-white divide-y divide-[#E5E3DE]">
              <div className="px-5 py-3 bg-[#F7F6F2] flex items-center justify-between">
                <span className="font-mono-tech text-[11px] text-[#615F59]">REPORT SUMMARY</span>
                <button
                  type="button"
                  onClick={() => setStep(1)}
                  className="text-xs font-medium text-[#C66A42] hover:underline cursor-pointer"
                >
                  Edit details
                </button>
              </div>
              <dl className="p-5 grid grid-cols-1 sm:grid-cols-2 gap-4 text-xs">
                <div>
                  <dt className="text-[#615F59]">Item &amp; Category</dt>
                  <dd className="font-medium text-[#191919] mt-0.5">
                    {itemName} &middot; {category}
                  </dd>
                </div>
                <div>
                  <dt className="text-[#615F59]">
                    {isLost ? 'Last Known Location' : 'Found Location'}
                  </dt>
                  <dd className="font-medium text-[#191919] mt-0.5">{location}</dd>
                </div>
                <div>
                  <dt className="text-[#615F59]">Date &amp; Approximate Time</dt>
                  <dd className="font-mono-tech text-[#191919] mt-0.5">
                    {occurredAt ? new Date(occurredAt).toLocaleString() : '—'}
                  </dd>
                </div>
                <div>
                  <dt className="text-[#615F59]">Photographs Attached</dt>
                  <dd className="font-medium text-[#191919] mt-0.5">
                    {photos.length > 0
                      ? `${photos.length} photograph${photos.length === 1 ? '' : 's'} ready`
                      : 'None (text matching only)'}
                  </dd>
                </div>
                <div className="sm:col-span-2">
                  <dt className="text-[#615F59]">Description</dt>
                  <dd className="text-[#191919] mt-0.5 leading-relaxed">{description}</dd>
                </div>
              </dl>
            </div>

            {/* Clear "What Happens After Submission" Explanation */}
            <div className="border border-[#E5E3DE] bg-[#F7F6F2] p-5 space-y-3">
              <div className="flex items-center gap-2">
                <ShieldCheck className="w-4 h-4 text-[#1F6E4A]" aria-hidden="true" />
                <h4 className="text-xs font-semibold text-[#191919]">{copy.afterSubmitTitle}</h4>
              </div>
              <ol className="space-y-2 text-xs text-[#575550]">
                {copy.afterSubmitSteps.map((line, idx) => (
                  <li key={idx} className="flex items-start gap-2.5">
                    <span className="font-mono-tech text-[11px] text-[#C66A42] font-medium shrink-0">
                      0{idx + 1}.
                    </span>
                    <span className="leading-relaxed">{line}</span>
                  </li>
                ))}
              </ol>
            </div>
          </div>
        ) : null}

        {/* Live Upload & Agent Progress */}
        {submitting && uploadProgress ? (
          <div
            role="status"
            aria-live="polite"
            className="border border-[#E5E3DE] bg-[#F7F6F2] p-4 space-y-2.5"
          >
            <div className="flex items-center justify-between gap-3 text-xs">
              <span className="font-medium text-[#191919]">{uploadProgress.stage}</span>
              <span className="font-mono-tech text-[#575550] tabular-nums">
                {uploadProgress.percent}%
              </span>
            </div>
            <div
              role="progressbar"
              aria-valuenow={uploadProgress.percent}
              aria-valuemin={0}
              aria-valuemax={100}
              aria-label="Photograph upload and report processing progress"
              className="h-1.5 w-full bg-[#E5E3DE] overflow-hidden"
            >
              <div
                className="h-full bg-[#C66A42] transition-[width] duration-200"
                style={{ width: `${Math.min(100, Math.max(0, uploadProgress.percent))}%` }}
              />
            </div>
          </div>
        ) : null}

        {/* Form Footer Navigation */}
        <div className="pt-5 border-t border-[#E5E3DE] flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div className="flex items-center gap-2 text-xs text-[#615F59]">
            <Info className="w-4 h-4 shrink-0" aria-hidden="true" />
            <span>
              {isSignedIn
                ? 'Uploads photographs via authenticated Cloudinary API, saves to Cloud Firestore, and runs Gemini Vision & Matching.'
                : 'Preview mode runs local weighted matching. Sign in with Google for Cloudinary uploads & Cloud Firestore persistence.'}
            </span>
          </div>

          <div className="flex items-center justify-end gap-3 shrink-0">
            {step > 1 ? (
              <button
                type="button"
                onClick={handleBack}
                disabled={submitting}
                className="inline-flex items-center gap-2 px-4 py-2.5 border border-[#E5E3DE] bg-white text-sm font-medium text-[#191919] hover:border-[#191919] transition-colors cursor-pointer disabled:opacity-50"
              >
                <ArrowLeft className="w-4 h-4" aria-hidden="true" />
                <span>Back</span>
              </button>
            ) : null}

            {step < 3 ? (
              <button
                key="wizard-next"
                type="button"
                onClick={handleNext}
                className="inline-flex items-center gap-2 px-6 py-2.5 bg-[#191919] text-[#F7F6F2] text-sm font-medium hover:bg-[#C66A42] transition-colors whitespace-nowrap cursor-pointer"
              >
                <span>Continue to Step {step + 1}</span>
                <ArrowRight className="w-4 h-4" aria-hidden="true" />
              </button>
            ) : (
              <button
                key="wizard-submit"
                type="submit"
                disabled={submitting}
                className="inline-flex items-center gap-2 px-6 py-2.5 bg-[#191919] text-[#F7F6F2] text-sm font-medium hover:bg-[#C66A42] transition-colors whitespace-nowrap cursor-pointer disabled:opacity-60"
              >
                {submitting ? (
                  <>
                    <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" />
                    <span>{uploadProgress?.stage ? 'Uploading & Processing...' : 'Running AI Matching...'}</span>
                  </>
                ) : (
                  <>
                    <span>{copy.submitLabel}</span>
                    <ArrowRight className="w-4 h-4" aria-hidden="true" />
                  </>
                )}
              </button>
            )}
          </div>
        </div>
      </form>
    </div>
  );
};

export const LostReportView: React.FC<Omit<ReportFormViewProps, 'reportType'>> = (props) => (
  <ReportFormView {...props} reportType="lost" />
);

export const FoundReportView: React.FC<Omit<ReportFormViewProps, 'reportType'>> = (props) => (
  <ReportFormView {...props} reportType="found" />
);
