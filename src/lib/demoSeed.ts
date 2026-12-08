import { buildDeterministicNotificationId } from '../shared/engine';
import type {
  AgentLog,
  ChatMessage,
  ContactRequestRecord,
  ConversationRecord,
  ItemReport,
  MatchRecord,
  MeetingProposal,
  NotificationItem,
  SafetyReportRecord,
  VerificationRecord,
} from '../shared/types';

import heroBelongingsImg from '../assets/images/hero_editorial_belongings_1796707878152.jpg';
import cameraLeicaImg from '../assets/images/discovery_camera_leica_1796707870177.jpg';
import watchChronoImg from '../assets/images/discovery_watch_chrono_1796707872166.jpg';
import briefcaseLeatherImg from '../assets/images/discovery_briefcase_leather_1796707874265.jpg';
import headphonesSilverImg from '../assets/images/discovery_headphones_silver_1796707882149.jpg';
import transitArchiveImg from '../assets/images/editorial_transit_archive_1796707874440.jpg';

export const EDITORIAL_IMAGES = {
  heroBelongings: heroBelongingsImg,
  cameraLeica: cameraLeicaImg,
  watchChrono: watchChronoImg,
  briefcaseLeather: briefcaseLeatherImg,
  headphonesSilver: headphonesSilverImg,
  transitArchive: transitArchiveImg,
} as const;

export const PREVIEW_UID = 'preview_member_01';
export const COUNTERPART_UID = 'network_finder_02';

export function createPreviewSeedState(): {
  reports: ItemReport[];
  matches: MatchRecord[];
  contactRequests: ContactRequestRecord[];
  conversations: ConversationRecord[];
  messagesByConversation: Record<string, ChatMessage[]>;
  meetingsByConversation: Record<string, MeetingProposal[]>;
  safetyReports: SafetyReportRecord[];
  verifications: VerificationRecord[];
  notifications: NotificationItem[];
  agentLogs: AgentLog[];
  privateSecretsMap: Record<string, string>;
} {
  const reports: ItemReport[] = [
    {
      id: 'rep_lost_camera_01',
      type: 'lost',
      reporterUid: PREVIEW_UID,
      reporterName: 'Lost Item Owner',
      itemName: 'Black 35mm Rangefinder Film Camera',
      description:
        'Matte black mechanical rangefinder camera with slight brass wear along the top left plate and a dark charcoal woven rope wrist strap. Left near the espresso counter before boarding.',
      category: 'Cameras & Optics',
      location: 'Zurich Main Station, Platform 7 Espresso Bar',
      occurredAt: '2026-12-07T14:15:00.000Z',
      imageUrl: EDITORIAL_IMAGES.cameraLeica,
      visualFeatures: {
        category: 'Cameras & Optics',
        primaryColor: 'Matte Black',
        secondaryColors: ['Aged Brass', 'Charcoal'],
        shape: 'Compact rectangular rangefinder body',
        brand: 'Leica',
        visibleCharacteristics: [
          'Brassing on top plate corners',
          'Braided charcoal cord wrist strap',
          '35mm manual focus lens mounted',
        ],
        clarity: 'clear',
        summary: 'Matte black rangefinder film camera showing light brass wear and charcoal cord strap.',
      },
      hasPrivateCharacteristics: true,
      status: 'matched',
      createdAt: '2026-12-07T15:00:00.000Z',
      updatedAt: '2026-12-07T15:10:00.000Z',
    },
    {
      id: 'rep_found_camera_02',
      type: 'found',
      reporterUid: COUNTERPART_UID,
      reporterName: 'Verified Finder',
      itemName: 'Vintage Black Rangefinder with Rope Strap',
      description:
        'Turned in at the north concourse lost property desk. Matte black manual camera with brassing on the upper corner, black prime lens, and braided grey-black wrist cord.',
      category: 'Cameras & Optics',
      location: 'Zurich Main Station, North Concourse Desk',
      occurredAt: '2026-12-07T16:05:00.000Z',
      imageUrl: EDITORIAL_IMAGES.cameraLeica,
      visualFeatures: {
        category: 'Cameras & Optics',
        primaryColor: 'Matte Black',
        secondaryColors: ['Brass', 'Dark Grey'],
        shape: 'Rectangular rangefinder camera',
        brand: 'Leica',
        visibleCharacteristics: [
          'Exposed brass along top edge',
          'Braided dark wrist strap',
          'Manual prime lens attached',
        ],
        clarity: 'clear',
        summary: 'Manual rangefinder camera with brass edge wear and dark braided wrist strap.',
      },
      hasPrivateCharacteristics: true,
      status: 'matched',
      createdAt: '2026-12-07T16:15:00.000Z',
      updatedAt: '2026-12-07T16:20:00.000Z',
    },
    {
      id: 'rep_lost_watch_03',
      type: 'lost',
      reporterUid: PREVIEW_UID,
      reporterName: 'Lost Item Owner',
      itemName: 'Stainless Steel Mechanical Chronograph',
      description:
        'Brushed steel chronograph wristwatch with slate grey sunburst dial, tachymeter bezel, and cognac brown stitched leather strap. Removed during security screening.',
      category: 'Watches & Jewelry',
      location: 'Terminal B Departure Lounge, Gate 14',
      occurredAt: '2026-12-06T18:30:00.000Z',
      imageUrl: EDITORIAL_IMAGES.watchChrono,
      visualFeatures: {
        category: 'Watches & Jewelry',
        primaryColor: 'Brushed Steel',
        secondaryColors: ['Cognac Brown', 'Slate Grey'],
        shape: 'Circular chronograph case',
        brand: 'Mechanical Chronograph',
        visibleCharacteristics: [
          'Tachymeter steel bezel',
          'Contrast-stitched cognac calfskin strap',
          'Three subdials with date aperture',
        ],
        clarity: 'clear',
        summary: 'Brushed stainless mechanical chronograph on stitched cognac leather strap.',
      },
      hasPrivateCharacteristics: true,
      status: 'open',
      createdAt: '2026-12-06T19:45:00.000Z',
      updatedAt: '2026-12-06T19:45:00.000Z',
    },
    {
      id: 'rep_found_briefcase_04',
      type: 'found',
      reporterUid: COUNTERPART_UID,
      reporterName: 'Verified Finder',
      itemName: 'Dark Espresso Leather Folio Briefcase',
      description:
        'Structured full-grain dark brown leather portfolio with antique brass clasp left on concrete seating beside a silver spiral notebook.',
      category: 'Bags & Luggage',
      location: 'Central Rail Platform 4 Bench',
      occurredAt: '2026-12-07T11:20:00.000Z',
      imageUrl: EDITORIAL_IMAGES.briefcaseLeather,
      visualFeatures: {
        category: 'Bags & Luggage',
        primaryColor: 'Espresso Brown',
        secondaryColors: ['Antique Brass'],
        shape: 'Structured rectangular folio briefcase',
        brand: 'Unknown',
        visibleCharacteristics: [
          'Front flap with brass tongue clasp',
          'Top stitched leather handle',
          'Full-grain distressed patina',
        ],
        clarity: 'clear',
        summary: 'Structured dark espresso leather folio briefcase with brass front latch.',
      },
      hasPrivateCharacteristics: true,
      status: 'open',
      createdAt: '2026-12-07T11:40:00.000Z',
      updatedAt: '2026-12-07T11:40:00.000Z',
    },
    {
      id: 'rep_found_headphones_05',
      type: 'found',
      reporterUid: COUNTERPART_UID,
      reporterName: 'Verified Finder',
      itemName: 'Brushed Silver Over-Ear Wireless Headphones',
      description:
        'Anodized silver wireless over-ear headphones with warm taupe leather ear cushions left on the oak window table.',
      category: 'Audio & Wearables',
      location: 'Odeon Corner Café, Window Table',
      occurredAt: '2026-12-06T10:10:00.000Z',
      imageUrl: EDITORIAL_IMAGES.headphonesSilver,
      visualFeatures: {
        category: 'Audio & Wearables',
        primaryColor: 'Brushed Silver',
        secondaryColors: ['Warm Stone'],
        shape: 'Over-ear wireless headphones',
        brand: 'Unknown',
        visibleCharacteristics: [
          'Perforated aluminum earcup grills',
          'Warm taupe leather headband and pads',
          'Tactile buttons along right cup',
        ],
        clarity: 'clear',
        summary: 'Brushed aluminum over-ear wireless headphones with warm stone leather pads.',
      },
      hasPrivateCharacteristics: true,
      status: 'open',
      createdAt: '2026-12-06T10:30:00.000Z',
      updatedAt: '2026-12-06T10:30:00.000Z',
    },
  ];

  // Exact weighted score: 94*0.35 (32.9) + 89*0.30 (26.7) + 90*0.20 (18.0) + 96*0.15 (14.4) = 92
  const matches: MatchRecord[] = [
    {
      id: 'match_camera_01',
      lostReportId: 'rep_lost_camera_01',
      foundReportId: 'rep_found_camera_02',
      lostOwnerUid: PREVIEW_UID,
      foundOwnerUid: COUNTERPART_UID,
      participants: [PREVIEW_UID, COUNTERPART_UID],
      visualScore: 94,
      descriptionScore: 89,
      locationScore: 90,
      temporalScore: 96,
      overallScore: 92,
      matchingCharacteristics: [
        'Category: Cameras & Optics',
        'Primary finish: Matte Black',
        'Maker / Brand: Leica',
        'Brass wear along upper left top plate',
        'Braided charcoal cord wrist strap',
      ],
      locationCompatibility:
        'Strong location overlap inside Zurich Main Station (Platform 7 Espresso Bar to North Concourse Desk).',
      timeCompatibility: 'Found within 2 hours after reported loss.',
      explanation:
        'Both reports describe a matte black mechanical 35mm rangefinder exhibiting distinctive brass patina on the top plate and fitted with a charcoal braided wrist strap, logged at the same rail station less than two hours after the reported loss. Inspect the match and initiate private contact to verify ownership.',
      confidenceLabel: 'High Match Confidence',
      verificationStatus: 'unverified',
      matchStatus: 'Potential Match',
      contactRequestStatus: 'Not Requested',
      conversationStatus: 'Not Started',
      recoveryLifecycleStatus: 'Pending Verification',
      recoveryStatus: 'Potential Match',
      humanConfirmedBy: '',
      collectionNotes: '',
      finderHandoverConfirmed: false,
      ownerReceiptConfirmed: false,
      createdAt: '2026-12-07T16:21:00.000Z',
      updatedAt: '2026-12-07T16:25:00.000Z',
    },
  ];

  // Deterministic deduplicated match notifications sent to BOTH Lost Item Owner and Verified Finder
  const notifications: NotificationItem[] = [
    {
      id: buildDeterministicNotificationId({
        type: 'match_found',
        matchId: 'match_camera_01',
        recipientUid: PREVIEW_UID,
      }),
      recipientUid: PREVIEW_UID,
      senderUid: COUNTERPART_UID,
      type: 'match_found',
      title: 'Potential match found (92% — High Match Confidence)',
      message:
        'A found camera logged at Zurich Main Station aligns closely with your lost report. Inspect the match and select Contact Finder to verify ownership privately.',
      relatedMatchId: 'match_camera_01',
      read: false,
      createdAt: '2026-12-07T16:22:00.000Z',
    },
    {
      id: buildDeterministicNotificationId({
        type: 'match_found',
        matchId: 'match_camera_01',
        recipientUid: COUNTERPART_UID,
      }),
      recipientUid: COUNTERPART_UID,
      senderUid: PREVIEW_UID,
      type: 'match_found',
      title: 'Potential owner match detected (92% — High Match Confidence)',
      message:
        'A lost camera report aligns with your found submission. No personal details were shared; wait for the Lost Item Owner to initiate private chat.',
      relatedMatchId: 'match_camera_01',
      read: false,
      createdAt: '2026-12-07T16:22:00.000Z',
    },
  ];

  const agentLogs: AgentLog[] = [
    {
      id: 'log_01',
      ownerUid: PREVIEW_UID,
      agent: 'VISION_AGENT',
      action: 'extract_visual_features',
      status: 'completed',
      summary: 'Extracted structured visual profile (clear clarity, Matte Black Cameras & Optics).',
      relatedId: 'rep_found_camera_02',
      durationMs: 1180,
      timestamp: '2026-12-07T16:20:10.000Z',
    },
    {
      id: 'log_02',
      ownerUid: PREVIEW_UID,
      agent: 'MATCHING_AGENT',
      action: 'rank_weighted_matches',
      status: 'completed',
      summary: 'Evaluated 3 opposite-type reports using 35/30/20/15 weights; 1 high-confidence match ranked.',
      relatedId: 'match_camera_01',
      durationMs: 940,
      timestamp: '2026-12-07T16:21:00.000Z',
    },
    {
      id: 'log_03',
      ownerUid: PREVIEW_UID,
      agent: 'NOTIFICATION_AGENT',
      action: 'dispatch_match_found',
      status: 'completed',
      summary: 'Dispatched 2 deduplicated match notifications (Lost Item Owner & Verified Finder) with zero PII.',
      relatedId: 'match_camera_01',
      durationMs: 42,
      timestamp: '2026-12-07T16:22:00.000Z',
    },
  ];

  // Kept strictly internal for preview verification evaluation; never rendered in UI
  const privateSecretsMap: Record<string, string> = {
    rep_lost_camera_01: 'Ilford HP5 400 film loaded inside; initials R.K. engraved on inside of baseplate.',
    rep_found_camera_02: 'Ilford HP5 400 film loaded inside; initials R.K. engraved on inside of baseplate.',
    rep_lost_watch_03: 'Caseback engraved 2024-09-14 with tiny scratch near 7 o-clock lug.',
    rep_found_briefcase_04: 'Blue silk lining inside pocket with Swiss transit card sleeve.',
    rep_found_headphones_05: 'Tiny initials M.S. etched beneath left ear cushion.',
  };

  return {
    reports,
    matches,
    contactRequests: [],
    conversations: [],
    messagesByConversation: {},
    meetingsByConversation: {},
    safetyReports: [],
    verifications: [],
    notifications,
    agentLogs,
    privateSecretsMap,
  };
}
