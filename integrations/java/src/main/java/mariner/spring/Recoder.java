package mariner.spring;

import java.io.ByteArrayOutputStream;
import java.nio.ByteBuffer;
import java.nio.CharBuffer;
import java.nio.charset.Charset;
import java.nio.charset.CharsetDecoder;
import java.nio.charset.CharsetEncoder;
import java.nio.charset.CoderResult;
import java.nio.charset.CodingErrorAction;
import java.nio.charset.StandardCharsets;

/**
 * The page endpoint's answer (UTF-8) back in the page's charset, part by part: a character the charset lacks as a
 * character reference ({@code &#N;}), a character split between two parts kept for the next, one left unfinished at
 * the end (or bytes that are no UTF-8) as U+FFFD's ({@code &#65533;} where the charset lacks it)
 */
final class Recoder {

  private static final CharBuffer NONE = CharBuffer.allocate(0);

  private final CharsetDecoder decoder =
      StandardCharsets.UTF_8
          .newDecoder()
          .onMalformedInput(CodingErrorAction.REPLACE)
          .onUnmappableCharacter(CodingErrorAction.REPLACE);
  private final CharsetEncoder encoder;
  private final ByteBuffer bytes = ByteBuffer.allocate(8 * 1024);
  private byte[] carry = new byte[0];

  Recoder(Charset charset) {
    this.encoder =
        charset
            .newEncoder()
            .onMalformedInput(CodingErrorAction.REPORT)
            .onUnmappableCharacter(CodingErrorAction.REPORT);
  }

  /** A part of the answer in the page's charset (an unfinished character at its end kept for the next) */
  byte[] part(byte[] part, int offset, int length) {
    ByteBuffer in;
    if (carry.length == 0) {
      in = ByteBuffer.wrap(part, offset, length);
    } else {
      in = ByteBuffer.allocate(carry.length + length).put(carry).put(part, offset, length).flip();
    }
    CharBuffer chars = decoded(in, false);
    carry = new byte[in.remaining()];
    in.get(carry);
    ByteArrayOutputStream out = new ByteArrayOutputStream(chars.remaining() + 16);
    encode(chars, out);
    return out.toByteArray();
  }

  /** The end of the answer: a character it left unfinished, and what the charset writes last */
  byte[] finish() {
    CharBuffer chars = decoded(ByteBuffer.wrap(carry), true);
    carry = new byte[0];
    ByteArrayOutputStream out = new ByteArrayOutputStream(16);
    encode(chars, out);
    bytes.clear();
    while (encoder.encode(NONE, bytes, true).isOverflow()) {
      drain(out);
    }
    while (encoder.flush(bytes).isOverflow()) {
      drain(out);
    }
    drain(out);
    return out.toByteArray();
  }

  /** The characters of the bytes (UTF-8 is never fewer bytes than characters); what ends unfinished stays in it */
  private CharBuffer decoded(ByteBuffer in, boolean end) {
    CharBuffer chars = CharBuffer.allocate(in.remaining() + 2);
    decoder.decode(in, chars, end);
    if (end) {
      decoder.flush(chars);
    }
    return chars.flip();
  }

  /** Whole characters, those the charset lacks as references */
  private void encode(CharBuffer chars, ByteArrayOutputStream out) {
    bytes.clear();
    for (; ; ) {
      CoderResult result = encoder.encode(chars, bytes, false);
      if (result.isUnderflow()) {
        break;
      }
      if (result.isOverflow()) {
        drain(out);
        continue;
      }
      // Unmappable (or a lone surrogate, which the decoder never makes): its code point as a reference
      int codePoint = result.isUnmappable() ? Character.codePointAt(chars, 0) : 0xFFFD;
      chars.position(chars.position() + result.length());
      CharBuffer reference = CharBuffer.wrap("&#" + codePoint + ";");
      while (encoder.encode(reference, bytes, false).isOverflow()) {
        drain(out);
      }
    }
    drain(out);
  }

  private void drain(ByteArrayOutputStream out) {
    bytes.flip();
    out.write(bytes.array(), bytes.arrayOffset() + bytes.position(), bytes.remaining());
    bytes.clear();
  }
}
