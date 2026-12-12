import CryptoKit
import Flutter
import Security
import UIKit

@main
@objc class AppDelegate: FlutterAppDelegate, FlutterImplicitEngineDelegate {
  override func application(
    _ application: UIApplication,
    didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]?
  ) -> Bool {
    return super.application(application, didFinishLaunchingWithOptions: launchOptions)
  }

  func didInitializeImplicitFlutterEngine(_ engineBridge: FlutterImplicitEngineBridge) {
    GeneratedPluginRegistrant.register(with: engineBridge.pluginRegistry)
    // mrep/security channel: real EC P-256 device key (Secure Enclave
    // where available) + the hardening signals Dart asks for. iOS has no
    // signing-certificate self-check or network-position cross-check, so
    // those return null/false (absence never blocks — see
    // device_hardening.dart).
    let registrar = engineBridge.pluginRegistry.registrar(forPlugin: "MrepSecurity")
    let channel = FlutterMethodChannel(
      name: "mrep/security",
      binaryMessenger: registrar.messenger()
    )
    channel.setMethodCallHandler { call, result in
      switch call.method {
      case "deviceSignals":
        result([
          "signatureSha256": NSNull(),
          "debuggerAttached": false,
          "hookDetected": false,
          "hookDetails": "",
        ])
      case "networkPosition":
        result(nil)
      case "deviceKeyEnsure":
        DeviceKeyManager.shared.ensure(result: result)
      case "deviceKeySign":
        let args = call.arguments as? [String: Any]
        guard let data = args?["data"] as? String else {
          result(FlutterError(code: "BAD_ARGS", message: "data (base64) required", details: nil))
          return
        }
        DeviceKeyManager.shared.sign(base64Data: data, result: result)
      case "deviceKeyWipe":
        DeviceKeyManager.shared.wipe()
        result(nil)
      default:
        result(FlutterMethodNotImplemented)
      }
    }
  }
}

/// EC P-256 device key for payload signing (audit B3/M15/M18).
///
/// Preferred: Secure Enclave key (`SecureEnclave.P256.Signing`). Only
/// its encrypted `dataRepresentation` is persisted, in the Keychain
/// (ThisDeviceOnly, after first unlock) — the private key never leaves
/// the enclave. Fallback (simulator / no enclave): a software
/// `P256.Signing` key whose raw representation is stored in the same
/// Keychain item, honestly reported as keyStorage="software".
///
/// Wire format matches Android: publicKey = base64 SubjectPublicKeyInfo
/// DER, signature = base64 raw ECDSA r||s (CryptoKit rawRepresentation).
final class DeviceKeyManager {
  static let shared = DeviceKeyManager()

  private let keychainAccount = "mrep.deviceKey.v1"
  // Stored blob: 1 tag byte (0x01 = Secure Enclave, 0x02 = software)
  // followed by the key representation.
  private let tagSecureEnclave: UInt8 = 0x01
  private let tagSoftware: UInt8 = 0x02

  private enum LoadedKey {
    case secureEnclave(SecureEnclave.P256.Signing.PrivateKey)
    case software(P256.Signing.PrivateKey)

    var isHardware: Bool {
      if case .secureEnclave = self { return true }
      return false
    }

    var publicKeyX963: Data {
      switch self {
      case .secureEnclave(let key): return key.publicKey.x963Representation
      case .software(let key): return key.publicKey.x963Representation
      }
    }

    func sign(_ data: Data) throws -> Data {
      switch self {
      case .secureEnclave(let key):
        return try key.signature(for: data).rawRepresentation
      case .software(let key):
        return try key.signature(for: data).rawRepresentation
      }
    }
  }

  func ensure(result: @escaping FlutterResult) {
    DispatchQueue.global(qos: .userInitiated).async {
      do {
        let key = try self.loadOrCreate()
        let payload: [String: Any] = [
          "publicKey": Self.spkiBase64(x963: key.publicKeyX963),
          "keyStorage": key.isHardware ? "hardware" : "software",
          "keyAlgorithm": "ES256",
        ]
        DispatchQueue.main.async { result(payload) }
      } catch {
        DispatchQueue.main.async {
          result(FlutterError(
            code: "DEVICE_KEY_ERROR",
            message: "\(error)",
            details: nil
          ))
        }
      }
    }
  }

  func sign(base64Data: String, result: @escaping FlutterResult) {
    DispatchQueue.global(qos: .userInitiated).async {
      do {
        guard let data = Data(base64Encoded: base64Data) else {
          throw NSError(domain: "MrepDeviceKey", code: 1,
                        userInfo: [NSLocalizedDescriptionKey: "bad base64"])
        }
        let key = try self.loadOrCreate()
        let signature = try key.sign(data)
        DispatchQueue.main.async {
          result(["signature": signature.base64EncodedString()])
        }
      } catch {
        DispatchQueue.main.async {
          result(FlutterError(
            code: "DEVICE_KEY_ERROR",
            message: "\(error)",
            details: nil
          ))
        }
      }
    }
  }

  func wipe() {
    let query: [String: Any] = [
      kSecClass as String: kSecClassGenericPassword,
      kSecAttrAccount as String: keychainAccount,
    ]
    SecItemDelete(query as CFDictionary)
  }

  private func loadOrCreate() throws -> LoadedKey {
    if let stored = keychainRead(), stored.count > 1 {
      let tag = stored[stored.startIndex]
      let body = stored.dropFirst()
      if tag == tagSecureEnclave {
        return .secureEnclave(
          try SecureEnclave.P256.Signing.PrivateKey(dataRepresentation: Data(body))
        )
      }
      return .software(try P256.Signing.PrivateKey(rawRepresentation: Data(body)))
    }
    // Create: Secure Enclave first, software fallback.
    if SecureEnclave.isAvailable,
       let key = try? SecureEnclave.P256.Signing.PrivateKey() {
      var blob = Data([tagSecureEnclave])
      blob.append(key.dataRepresentation)
      keychainWrite(blob)
      return .secureEnclave(key)
    }
    let key = P256.Signing.PrivateKey()
    var blob = Data([tagSoftware])
    blob.append(key.rawRepresentation)
    keychainWrite(blob)
    return .software(key)
  }

  private func keychainRead() -> Data? {
    let query: [String: Any] = [
      kSecClass as String: kSecClassGenericPassword,
      kSecAttrAccount as String: keychainAccount,
      kSecReturnData as String: true,
      kSecMatchLimit as String: kSecMatchLimitOne,
    ]
    var item: CFTypeRef?
    guard SecItemCopyMatching(query as CFDictionary, &item) == errSecSuccess else {
      return nil
    }
    return item as? Data
  }

  private func keychainWrite(_ data: Data) {
    wipe()
    let query: [String: Any] = [
      kSecClass as String: kSecClassGenericPassword,
      kSecAttrAccount as String: keychainAccount,
      kSecAttrAccessible as String: kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly,
      kSecValueData as String: data,
    ]
    SecItemAdd(query as CFDictionary, nil)
  }

  /// SubjectPublicKeyInfo DER for P-256: fixed 26-byte prefix + the
  /// uncompressed point (0x04 || x || y) from x963Representation.
  private static func spkiBase64(x963: Data) -> String {
    let prefix: [UInt8] = [
      0x30, 0x59, 0x30, 0x13, 0x06, 0x07, 0x2A, 0x86, 0x48, 0xCE, 0x3D, 0x02,
      0x01, 0x06, 0x08, 0x2A, 0x86, 0x48, 0xCE, 0x3D, 0x03, 0x01, 0x07, 0x03,
      0x42, 0x00,
    ]
    var der = Data(prefix)
    der.append(x963)
    return der.base64EncodedString()
  }
}
