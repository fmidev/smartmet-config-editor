/*
 * config-dump: parse a libconfig file with the libconfig C library and print every setting as
 *
 *   path <TAB> type <TAB> value <TAB> line
 *
 * Relative includes resolve against the directory of the file, as SmartMet Server sets it.
 * String values of settings whose names look like credentials, and strings that embed
 * credentials, are printed as <secret>. On a parse error prints "#ERROR <TAB> file:line <TAB> text"
 * and exits with 1. Used by the corpus tests to verify the TypeScript parser.
 */
#include <ctype.h>
#include <libconfig.h>
#include <libgen.h>
#include <regex.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

static regex_t secret_name;
static regex_t secret_value[2];

static int is_secret_name(const char *name)
{
  return name && regexec(&secret_name, name, 0, NULL, 0) == 0;
}

static int has_embedded_secret(const char *value)
{
  return regexec(&secret_value[0], value, 0, NULL, 0) == 0 ||
         regexec(&secret_value[1], value, 0, NULL, 0) == 0;
}

static void print_string(const char *s)
{
  for (; *s; s++)
  {
    if (*s == '\t')
      fputs("\\t", stdout);
    else if (*s == '\n')
      fputs("\\n", stdout);
    else if (*s == '\\')
      fputs("\\\\", stdout);
    else
      putchar(*s);
  }
}

static void dump(config_setting_t *s, const char *parent, int secret)
{
  char path[4096];
  const char *name = config_setting_name(s);
  int is_root = (config_setting_parent(s) == NULL);

  if (is_root)
    path[0] = '\0';
  else if (name)
    snprintf(path, sizeof path, "%s%s%s", parent, *parent ? "." : "", name);
  else
    snprintf(path, sizeof path, "%s.[%d]", parent, config_setting_index(s));

  secret = secret || is_secret_name(name);
  int line = config_setting_source_line(s);

  switch (config_setting_type(s))
  {
    case CONFIG_TYPE_GROUP:
    case CONFIG_TYPE_LIST:
    case CONFIG_TYPE_ARRAY:
    {
      int t = config_setting_type(s);
      if (!is_root)
        printf("%s\t%s\t%d\t%d\n",
               path,
               t == CONFIG_TYPE_GROUP ? "group" : t == CONFIG_TYPE_LIST ? "list" : "array",
               config_setting_length(s),
               line);
      for (int i = 0; i < config_setting_length(s); i++)
        dump(config_setting_get_elem(s, i), path, secret);
      break;
    }
    case CONFIG_TYPE_INT:
      printf("%s\tint\t%d\t%d\n", path, config_setting_get_int(s), line);
      break;
    case CONFIG_TYPE_INT64:
      printf("%s\tint64\t%lld\t%d\n", path, config_setting_get_int64(s), line);
      break;
    case CONFIG_TYPE_FLOAT:
      printf("%s\tfloat\t%.17g\t%d\n", path, config_setting_get_float(s), line);
      break;
    case CONFIG_TYPE_BOOL:
      printf("%s\tbool\t%s\t%d\n", path, config_setting_get_bool(s) ? "true" : "false", line);
      break;
    case CONFIG_TYPE_STRING:
    {
      const char *v = config_setting_get_string(s);
      printf("%s\tstring\t", path);
      if (secret || has_embedded_secret(v))
        fputs("<secret>", stdout);
      else
        print_string(v);
      printf("\t%d\n", line);
      break;
    }
  }
}

int main(int argc, char **argv)
{
  if (argc != 2)
  {
    fprintf(stderr, "Usage: config-dump <file>\n");
    return 2;
  }
  /* Keep these in sync with packages/core/src/secrets.ts */
  regcomp(&secret_name,
          "pass(wd|word)?|secret|token|api_?key|credential|conn(ection)?[_-]?str|connection-string|"
          "(^|[_.-])user(name)?([_.-]|$)|^user",
          REG_EXTENDED | REG_ICASE | REG_NOSUB);
  regcomp(&secret_value[0], "[a-z][a-z0-9+.-]*://[^[:space:]:@/]+:[^[:space:]@/]+@",
          REG_EXTENDED | REG_ICASE | REG_NOSUB);
  regcomp(&secret_value[1], "(^|[^[:alnum:]_])(password|passwd|pwd)[[:space:]]*=",
          REG_EXTENDED | REG_ICASE | REG_NOSUB);

  config_t cfg;
  config_init(&cfg);
  char dir[4096];
  strncpy(dir, argv[1], sizeof dir - 1);
  dir[sizeof dir - 1] = '\0';
  config_set_include_dir(&cfg, dirname(dir));

  if (!config_read_file(&cfg, argv[1]))
  {
    printf("#ERROR\t%s:%d\t%s\n",
           config_error_file(&cfg) ? config_error_file(&cfg) : argv[1],
           config_error_line(&cfg),
           config_error_text(&cfg));
    config_destroy(&cfg);
    return 1;
  }
  dump(config_root_setting(&cfg), "", 0);
  config_destroy(&cfg);
  return 0;
}
