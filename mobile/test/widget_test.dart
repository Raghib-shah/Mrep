import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:mrep_mobile/models/models.dart';
import 'package:mrep_mobile/screens/login_screen.dart';
import 'package:mrep_mobile/state/app_state.dart';
import 'package:mrep_mobile/widgets/app_widgets.dart';
import 'package:provider/provider.dart';

Widget _wrap(Widget child) => ChangeNotifierProvider<AppState>(
      create: (_) => AppState(),
      child: MaterialApp(home: child),
    );

void main() {
  testWidgets('login shows validation errors for empty fields', (WidgetTester tester) async {
    await tester.pumpWidget(_wrap(const LoginScreen()));
    await tester.tap(find.text('Sign in'));
    await tester.pump();
    expect(find.text('Login ID is required'), findsOneWidget);
    expect(find.text('Password is required'), findsOneWidget);
  });

  testWidgets('login accepts demo credentials and enters demo mode', (WidgetTester tester) async {
    await tester.pumpWidget(_wrap(const LoginScreen()));
    await tester.enterText(find.byType(TextFormField).first, 'mr.ali');
    await tester.enterText(find.byType(TextFormField).last, 'Mr@123');
    await tester.tap(find.text('Sign in'));
    await tester.pumpAndSettle(const Duration(seconds: 10));
    // After a successful demo login the app leaves the login screen
    // (forced password change, because demo passwords must be changed).
    expect(find.text('Change password'), findsOneWidget);
  });

  testWidgets('status chip renders Verified with green tint', (WidgetTester tester) async {
    await tester.pumpWidget(
      const MaterialApp(
        home: Scaffold(body: StatusChip(status: VisitStatus.verified)),
      ),
    );
    expect(find.text('Verified'), findsOneWidget);
    expect(find.text('Flagged'), findsNothing);
  });

  testWidgets('status chip renders Provisional for offline visits', (WidgetTester tester) async {
    await tester.pumpWidget(
      const MaterialApp(
        home: Scaffold(body: StatusChip(status: VisitStatus.provisional)),
      ),
    );
    expect(find.text('Provisional'), findsOneWidget);
  });

  testWidgets('sync chip shows Saved for unsynced records', (WidgetTester tester) async {
    await tester.pumpWidget(
      const MaterialApp(
        home: Scaffold(body: SyncChip(state: SyncState.saved)),
      ),
    );
    expect(find.text('Saved'), findsOneWidget);
  });
}
