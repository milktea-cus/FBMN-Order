import java.io.OutputStream;
import java.security.MessageDigest;
import java.util.HexFormat;
import java.util.jar.JarFile;

// JarFile verifies each signed entry as it is read. Reject unsigned payload
// entries, multiple signers, or any certificate other than the durable signer.
class VerifyBundleSigner {
    public static void main(String[] args) throws Exception {
        if (args.length != 2 || !args[1].matches("[a-f0-9]{64}")) throw new IllegalArgumentException("Invalid signer input");
        try (JarFile jar = new JarFile(args[0], true)) {
            int signed = 0;
            var entries = jar.entries();
            while (entries.hasMoreElements()) {
                var entry = entries.nextElement();
                if (entry.isDirectory()) continue;
                String name = entry.getName();
                if (name.matches("(?i)META-INF/(MANIFEST\\.MF|[^/]+\\.(SF|RSA|DSA|EC))")) continue;
                try (var stream = jar.getInputStream(entry)) {
                    stream.transferTo(OutputStream.nullOutputStream());
                }
                var signers = entry.getCodeSigners();
                if (signers == null || signers.length != 1) throw new SecurityException("Unsigned or multi-signed bundle entry");
                var cert = signers[0].getSignerCertPath().getCertificates().get(0);
                String actual = HexFormat.of().formatHex(MessageDigest.getInstance("SHA-256").digest(cert.getEncoded()));
                if (!actual.equals(args[1])) throw new SecurityException("Play bundle signer mismatch");
                signed++;
            }
            if (signed == 0 || jar.getEntry("base/manifest/AndroidManifest.xml") == null ||
                jar.getEntry("BundleConfig.pb") == null) throw new SecurityException("Invalid bundle");
        }
        System.out.println("Play bundle signer matches durable customer certificate: " + args[1]);
    }
}
