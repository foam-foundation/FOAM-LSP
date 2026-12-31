/**
 * @license
 * Copyright 2026 The FOAM Authors. All Rights Reserved.
 * http://www.apache.org/licenses/LICENSE-2.0
 */

// Writes lib/jdkClasses.json, the public top-level classes of Java's own java.* and
// javax.* packages, from the JDK that runs it. Run it with the newest JDK there is
// (24 or later, for java.lang.classfile):
//
//   java lib/JdkClasses.java > lib/jdkClasses.json
//
// The packages are those of this JDK. A package that Java dropped (javax.annotation,
// javax.xml.bind) now comes from a jar, which may have more classes than Java's had.
// The names in a package are those of every release the JDK can compile for, Java 8 on
// (lib/ct.sym, what `javac --release` reads), so that code for an older Java finds a
// class that was removed since: java.util.jar.Pack200.

import java.lang.classfile.ClassFile;
import java.lang.reflect.AccessFlag;
import java.net.URI;
import java.nio.file.FileSystem;
import java.nio.file.FileSystems;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.TreeMap;
import java.util.TreeSet;
import java.util.stream.Collectors;

public class JdkClasses {
  /** The ids, java/util/List, of the public top-level classes in the files of this ending. */
  static List<String> ids(FileSystem fs, String root, String ending) throws Exception {
    var out = new ArrayList<String>();
    try ( var files = Files.walk(fs.getPath(root)) ) {
      for ( Path file : (Iterable<Path>) files::iterator ) {
        // /modules/<module>/ or /<releases>/<module>/ stands before the package.
        if ( file.getNameCount() < 4 ) continue;
        String id = file.subpath(2, file.getNameCount()).toString();
        if ( ! id.matches("javax?/[\\w/]+" + ending) ) continue;
        if ( ClassFile.of().parse(Files.readAllBytes(file)).flags().has(AccessFlag.PUBLIC) ) {
          out.add(id.substring(0, id.length() - ending.length() + 1));
        }
      }
    }
    return out;
  }

  public static void main(String[] args) throws Exception {
    Map<String, TreeSet<String>> packages = new TreeMap<>();
    for ( String id : ids(FileSystems.getFileSystem(URI.create("jrt:/")), "/modules", "\\.class") ) {
      packages.computeIfAbsent(packageOf(id), p -> new TreeSet<>()).add(nameOf(id));
    }
    try ( var older = FileSystems.newFileSystem(Path.of(System.getProperty("java.home"), "lib", "ct.sym")) ) {
      for ( String id : ids(older, "/", "\\.sig") ) {
        var names = packages.get(packageOf(id));
        if ( names != null ) names.add(nameOf(id));
      }
    }
    System.out.println("{\n\"java\": " + Runtime.version().feature() + ",\n\"packages\": {\n" + packages.entrySet().stream()
      .map(e -> "\"" + e.getKey() + "\": \"" + String.join(" ", e.getValue()) + "\"")
      .collect(Collectors.joining(",\n")) + "\n}\n}");
  }

  static String packageOf(String id) { return id.substring(0, id.lastIndexOf('/')).replace('/', '.'); }

  static String nameOf(String id) { return id.substring(id.lastIndexOf('/') + 1); }
}
