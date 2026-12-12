import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:geolocator/geolocator.dart' as geo;
import 'package:mrep_mobile/main.dart';
import 'package:mrep_mobile/models/models.dart';
import 'package:mrep_mobile/screens/login_screen.dart';
import 'package:mrep_mobile/services/device_trust.dart';
import 'package:mrep_mobile/services/local_database.dart';
import 'package:mrep_mobile/services/secure_store.dart';
import 'package:mrep_mobile/state/app_state.dart';
import 'package:mrep_mobile/widgets/app_widgets.dart';
import 'package:provider/provider.dart';

import 'package:sqflite_common_ffi/sqflite_ffi.dart';

import 'fake_geolocator_adapter.dart';

/// AppState wired to in-memory secure storage + in-memory DB so widget
/// tests never wait on real platform channels (secure storage / sqflite)
/// inside the fake-async zone.
AppState _testState({FakeGeolocatorAdapter? adapter}) {
  sqfliteFfiInit();
  final InMemorySecureStore store = InMemorySecureStore();
  return AppState(
    secureStore: store,
    localDatabase: LocalDatabase(
      secureStore: store,
      databaseFactory: databaseFactoryFfiNoIsolate,
      databasePath: inMemoryDatabasePath,
    ),
    deviceKeyService: SoftwareDeviceKeyService(store),
    geolocatorAdapter: adapter,
  );
}

Widget _wrap(Widget child) => ChangeNotifierProvider<AppState>(
      create: (_) => _testState(),
      child: MaterialApp(home: child),
    );

void main() {
  testWidgets('login shows validation errors for empty fields',
      (WidgetTester tester) async {
    await tester.pumpWidget(_wrap(const LoginScreen()));
    await tester.tap(find.text('Sign in'));
    await tester.pump();
    expect(find.text('Login ID is required'), findsOneWidget);
    expect(find.text('Password is required'), findsOneWidget);
  });

  testWidgets('login accepts demo credentials and enters demo mode',
      (WidgetTester tester) async {
    await tester.pumpWidget(_wrap(const LoginScreen()));
    await tester.enterText(find.byType(TextFormField).first, 'mr.ali');
    await tester.enterText(find.byType(TextFormField).last, 'Mr@123');
    await tester.tap(find.text('Sign in'));
    await tester.pumpAndSettle(const Duration(seconds: 10));
    // After a successful demo login the app leaves the login screen
    // (forced password change, because demo passwords must be changed).
    expect(find.text('Change password'), findsOneWidget);
  });

  testWidgets('status chip renders Verified with green tint',
      (WidgetTester tester) async {
    await tester.pumpWidget(
      const MaterialApp(
        home: Scaffold(body: StatusChip(status: VisitStatus.verified)),
      ),
    );
    expect(find.text('Verified'), findsOneWidget);
    expect(find.text('Flagged'), findsNothing);
  });

  testWidgets('status chip renders Provisional for offline visits',
      (WidgetTester tester) async {
    await tester.pumpWidget(
      const MaterialApp(
        home: Scaffold(body: StatusChip(status: VisitStatus.provisional)),
      ),
    );
    expect(find.text('Provisional'), findsOneWidget);
  });

  testWidgets('sync chip shows Saved for unsynced records',
      (WidgetTester tester) async {
    await tester.pumpWidget(
      const MaterialApp(
        home: Scaffold(body: SyncChip(state: SyncState.saved)),
      ),
    );
    expect(find.text('Saved'), findsOneWidget);
  });

  testWidgets('app-open gate blocks on a mocked fix (no login shown)',
      (WidgetTester tester) async {
    final AppState state = _testState(
      adapter: FakeGeolocatorAdapter(
        positions: <geo.Position>[
          FakeGeolocatorAdapter.position(
            lat: 24.81305,
            lng: 67.03505,
            accuracy: 5,
            mocked: true,
          ),
        ],
      ),
    );
    await tester.pumpWidget(MRepApp(appState: state));
    await tester.pumpAndSettle();
    expect(find.text('Fake location detected'), findsOneWidget);
    expect(find.text('Sign in'), findsNothing);
  });

  testWidgets('app-open gate passes on a clean fix and shows login',
      (WidgetTester tester) async {
    final AppState state = _testState(
      adapter: FakeGeolocatorAdapter(
        positions: <geo.Position>[
          FakeGeolocatorAdapter.position(
            lat: 24.81305,
            lng: 67.03505,
            accuracy: 8,
          ),
        ],
      ),
    );
    await tester.pumpWidget(MRepApp(appState: state));
    await tester.pumpAndSettle();
    expect(find.text('Sign in'), findsOneWidget);
    expect(find.text('Fake location detected'), findsNothing);
  });

  testWidgets('app-open gate blocks when location services are off',
      (WidgetTester tester) async {
    final AppState state = _testState(
      adapter: FakeGeolocatorAdapter(serviceEnabled: false),
    );
    await tester.pumpWidget(MRepApp(appState: state));
    await tester.pumpAndSettle();
    expect(find.text('Location is off'), findsOneWidget);
    expect(find.text('Turn on Location'), findsOneWidget);
    expect(find.text('Sign in'), findsNothing);
  });
}
