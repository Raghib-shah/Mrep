import 'models.dart';

/// Seed data — EXACTLY the demo tenant from CONTRACT.md.
/// Used by DemoApiClient when the real API is unreachable, and by tests.
///
/// SECURITY-AUDIT fix: demo personas previously carried the REAL seed
/// passwords, which shipped inside the APK. Demo login now picks a persona
/// by login ID with no password (demo builds only, local data only) — the
/// same rule as the web demo. Real accounts are checked by the server only.
class SeedData {
  SeedData._();

  static const String companyName = 'Nova Pharma (Pvt) Ltd';
  static const String timezone = 'Asia/Karachi';

  static const Map<String, Map<String, String>> demoUsers =
      <String, Map<String, String>>{
    'mr.ali': <String, String>{
      'name': 'Ali Khan',
      'role': 'MR',
      'territory': 'Clifton/Defence',
    },
    'mr.sara': <String, String>{
      'name': 'Sara Malik',
      'role': 'MR',
      'territory': 'Gulshan/North Nazimabad',
    },
    'mr.bilal': <String, String>{
      'name': 'Bilal Hussain',
      'role': 'MR',
      'territory': 'Saddar/Korangi',
    },
    'asm.ahmed': <String, String>{
      'name': 'Ahmed Raza',
      'role': 'ASM',
      'territory': 'Karachi South',
    },
    'admin.nova': <String, String>{
      'name': 'Ayesha Siddiqui',
      'role': 'COMPANY_ADMIN',
      'territory': 'Karachi',
    },
  };

  static List<Doctor> doctors() => <Doctor>[
        Doctor(
          id: 'doc-1',
          name: 'Dr. Ayesha Khan',
          specialization: 'Cardiology',
          doctorClass: 'A',
          visitFrequencyPerMonth: 4,
          clinic: const Clinic(
            id: 'clinic-1',
            name: 'Aga Khan Clinic, Clifton',
            address: 'Clifton, Karachi',
            latitude: 24.8130,
            longitude: 67.0350,
          ),
        ),
        Doctor(
          id: 'doc-2',
          name: 'Dr. Bilal Ahmed',
          specialization: 'Internal Medicine',
          doctorClass: 'A',
          visitFrequencyPerMonth: 4,
          clinic: const Clinic(
            id: 'clinic-2',
            name: 'South City Hospital, Clifton',
            address: 'Clifton, Karachi',
            latitude: 24.8180,
            longitude: 67.0320,
          ),
        ),
        Doctor(
          id: 'doc-3',
          name: 'Dr. Sana Malik',
          specialization: 'Pediatrics',
          doctorClass: 'B',
          visitFrequencyPerMonth: 2,
          clinic: const Clinic(
            id: 'clinic-3',
            name: 'Liaquat National Clinic, Gulshan',
            address: 'Gulshan, Karachi',
            latitude: 24.9200,
            longitude: 67.0800,
          ),
        ),
        Doctor(
          id: 'doc-4',
          name: 'Dr. Usman Tariq',
          specialization: 'Dermatology',
          doctorClass: 'B',
          visitFrequencyPerMonth: 2,
          clinic: const Clinic(
            id: 'clinic-4',
            name: 'Ziauddin Clinic, North Nazimabad',
            address: 'North Nazimabad, Karachi',
            latitude: 24.9400,
            longitude: 67.0400,
          ),
        ),
        Doctor(
          id: 'doc-5',
          name: 'Dr. Hina Raza',
          specialization: 'Gynecology',
          doctorClass: 'C',
          visitFrequencyPerMonth: 1,
          clinic: const Clinic(
            id: 'clinic-5',
            name: 'Mamji Hospital, Saddar',
            address: 'Saddar, Karachi',
            latitude: 24.8600,
            longitude: 67.0100,
          ),
        ),
        Doctor(
          id: 'doc-6',
          name: 'Dr. Faisal Qureshi',
          specialization: 'Orthopedics',
          doctorClass: 'C',
          visitFrequencyPerMonth: 1,
          clinic: const Clinic(
            id: 'clinic-6',
            name: 'Patel Hospital, Korangi',
            address: 'Korangi, Karachi',
            latitude: 24.8500,
            longitude: 67.1400,
          ),
        ),
      ];

  /// December 2026 tour plan for mr.ali (today = 2026-12-11, Friday).
  /// Weekdays 09:30-17:30; A=4/month, B=2/month, C=1/month.
  static List<TourPlanEntry> decemberPlan() {
    final List<Doctor> docs = doctors();
    Doctor byId(String id) => docs.firstWhere((Doctor d) => d.id == id);
    return <TourPlanEntry>[
      TourPlanEntry(
        id: 'plan-2026-12-01',
        clientId: 'plan-2026-12-01',
        date: '2026-12-11',
        startTime: '09:30',
        endTime: '10:15',
        doctor: byId('doc-1'),
        purpose: 'New cardiology range briefing',
        priority: 'A',
      ),
      TourPlanEntry(
        id: 'plan-2026-12-02',
        clientId: 'plan-2026-12-02',
        date: '2026-12-11',
        startTime: '11:00',
        endTime: '11:45',
        doctor: byId('doc-2'),
        purpose: 'Follow-up on samples',
        priority: 'A',
      ),
      TourPlanEntry(
        id: 'plan-2026-12-03',
        clientId: 'plan-2026-12-03',
        date: '2026-12-11',
        startTime: '14:00',
        endTime: '14:30',
        doctor: byId('doc-3'),
        purpose: 'Paediatric range introduction',
        priority: 'B',
      ),
      TourPlanEntry(
        id: 'plan-2026-12-04',
        clientId: 'plan-2026-12-04',
        date: '2026-12-12',
        startTime: '09:30',
        endTime: '10:00',
        doctor: byId('doc-4'),
        purpose: 'Dermatology samples',
        priority: 'B',
      ),
      TourPlanEntry(
        id: 'plan-2026-12-05',
        clientId: 'plan-2026-12-05',
        date: '2026-12-14',
        startTime: '10:00',
        endTime: '10:30',
        doctor: byId('doc-5'),
        purpose: 'Routine visit',
        priority: 'C',
      ),
      TourPlanEntry(
        id: 'plan-2026-12-06',
        clientId: 'plan-2026-12-06',
        date: '2026-12-15',
        startTime: '11:00',
        endTime: '11:30',
        doctor: byId('doc-6'),
        purpose: 'Orthopaedic range briefing',
        priority: 'C',
      ),
      TourPlanEntry(
        id: 'plan-2026-12-07',
        clientId: 'plan-2026-12-07',
        date: '2026-12-16',
        startTime: '09:30',
        endTime: '10:15',
        doctor: byId('doc-1'),
        purpose: 'Second cardiology visit',
        priority: 'A',
      ),
      TourPlanEntry(
        id: 'plan-2026-12-08',
        clientId: 'plan-2026-12-08',
        date: '2026-12-17',
        startTime: '09:30',
        endTime: '10:15',
        doctor: byId('doc-2'),
        purpose: 'Second internal-medicine visit',
        priority: 'A',
      ),
    ];
  }

  /// Seeded history: 2 Verified + 1 Flagged visit (CONTRACT.md).
  static List<Visit> visitHistory() {
    final List<Doctor> docs = doctors();
    return <Visit>[
      Visit(
        id: 'visit-seed-1',
        clientId: 'visit-seed-1',
        doctor: docs[0],
        startedAtUtc: DateTime.utc(2026, 12, 9, 4, 35),
        endedAtUtc: DateTime.utc(2026, 12, 9, 4, 52),
        status: VisitStatus.verified,
        distanceM: 12,
        accuracyM: 8,
        syncState: SyncState.synced,
      ),
      Visit(
        id: 'visit-seed-2',
        clientId: 'visit-seed-2',
        doctor: docs[1],
        startedAtUtc: DateTime.utc(2026, 12, 10, 5, 5),
        endedAtUtc: DateTime.utc(2026, 12, 10, 5, 24),
        status: VisitStatus.verified,
        distanceM: 18,
        accuracyM: 11,
        syncState: SyncState.synced,
      ),
      Visit(
        id: 'visit-seed-3',
        clientId: 'visit-seed-3',
        doctor: docs[2],
        startedAtUtc: DateTime.utc(2026, 12, 10, 9, 10),
        endedAtUtc: DateTime.utc(2026, 12, 10, 9, 13),
        status: VisitStatus.flagged,
        distanceM: 22,
        accuracyM: 14,
        reasons: <String>['Visit shorter than minimum 5 minutes (3 min)'],
        syncState: SyncState.synced,
      ),
    ];
  }

  static List<AppNotification> notifications() => <AppNotification>[
        AppNotification(
          id: 'notif-1',
          title: 'Tour plan approved',
          body: 'Your December 2026 tour plan was approved by Ahmed Raza.',
          createdAtUtc: DateTime.utc(2026, 12, 1, 6, 0),
        ),
        AppNotification(
          id: 'notif-2',
          title: 'Visit flagged for review',
          body:
              'Your visit to Dr. Sana Malik on 10 Dec was flagged: shorter than 5 minutes.',
          createdAtUtc: DateTime.utc(2026, 12, 10, 9, 30),
        ),
        AppNotification(
          id: 'notif-3',
          title: 'Plan reminder',
          body:
              '3 visits are planned for today, 11 Dec. First visit 09:30 — Dr. Ayesha Khan.',
          createdAtUtc: DateTime.utc(2026, 12, 11, 3, 0),
        ),
      ];

  static const List<String> products = <String>[
    'CardioPlus 10mg',
    'GlucoMet 500mg',
    'PediaVit Syrup',
    'DermaClear Cream',
    'OrthoFlex Tablets',
    'GynaeCare 200mg',
  ];
}
