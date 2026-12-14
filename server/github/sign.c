#include <moonbit.h>
#include <openssl/evp.h>
#include <openssl/pem.h>

static int refuse_password(char *buf, int size, int rwflag, void *user) {
    return 0;
}

MOONBIT_FFI_EXPORT int dstag_github_sign(moonbit_bytes_t pem, moonbit_bytes_t data, moonbit_bytes_t out) {
    BIO *bio = BIO_new_mem_buf(pem, Moonbit_array_length(pem));
    if (!bio) return 0;
    EVP_PKEY *key = PEM_read_bio_PrivateKey(bio, NULL, refuse_password, NULL);
    BIO_free(bio);
    EVP_MD_CTX *ctx = EVP_MD_CTX_new();
    size_t size = Moonbit_array_length(out);
    int ok = key && ctx && EVP_PKEY_base_id(key) == EVP_PKEY_RSA &&
        EVP_DigestSignInit(ctx, NULL, EVP_sha256(), NULL, key) == 1 &&
        EVP_DigestSign(ctx, out, &size, data, Moonbit_array_length(data)) == 1;
    EVP_MD_CTX_free(ctx);
    EVP_PKEY_free(key);
    return ok ? (int)size : 0;
}
